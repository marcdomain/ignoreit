const vscode = require('vscode');
const { feature } = require('./features');
const { hiddenRanges, isEnvFile, DEFAULT_FILES } = require('./mask');
const { normalize } = require('./patterns');

const { window, workspace, commands, Range, ThemeColor } = vscode;
const settings = uri => workspace.getConfiguration('ignoreit', uri);

/** Hides secret values on screen, so they do not leak in screen shares, streams or screenshots. */
class MaskView {
  constructor() {
    this.shown = false;
    this.peeked = null;
    this.timers = new Map();
    this.hide = window.createTextEditorDecorationType({ textDecoration: 'none; display: none;' });
    const dots = color => window.createTextEditorDecorationType({ before: { contentText: '••••••••', color: new ThemeColor(color) } });
    this.dots = dots('descriptionForeground');
    this.keyDots = dots('editorWarning.foreground');
    this.ranges = new Map();
  }

  enabled(uri) {
    return !this.shown && feature(settings(uri), 'hideValues');
  }

  update(editor) {
    const { document } = editor;
    const key = document.uri.toString();
    const files = normalize(settings(document.uri).get('hideValuesIn', DEFAULT_FILES));
    const all = this.enabled(document.uri) ? hiddenRanges(document.getText(), document.uri.path, { files }) : [];
    this.ranges.set(key, all);
    const p = this.peeked && this.peeked.uri === key ? this.peeked : null;
    const ranges = p ? all.filter(r => !(r.line === p.line && r.start === p.start)) : all;
    editor.setDecorations(this.hide, ranges.map(r => new Range(r.line, r.start, r.line, r.end)));
    const at = list => list.map(r => new Range(r.line, r.start, r.line, r.start));
    editor.setDecorations(this.dots, at(ranges.filter(r => !r.secret)));
    editor.setDecorations(this.keyDots, at(ranges.filter(r => r.secret)));
  }

  refresh() {
    window.visibleTextEditors.forEach(editor => this.update(editor));
    this.context();
  }

  queue(document) {
    const key = document.uri.toString();
    clearTimeout(this.timers.get(key));
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      window.visibleTextEditors.filter(e => e.document === document).forEach(e => this.update(e));
      this.context();
    }, 150));
  }

  context() {
    const editor = window.activeTextEditor;
    const doc = editor && editor.document;
    const relevant = Boolean(doc) && feature(settings(doc.uri), 'hideValues')
      && (isEnvFile(doc.uri.path) || this.shown || (this.ranges.get(doc.uri.toString()) || []).length > 0);
    commands.executeCommand('setContext', 'ignoreit.canHideValues', relevant);
    commands.executeCommand('setContext', 'ignoreit.valuesShown', this.shown);
  }

  /** The hidden value at or after a position on its line, or the last one before it. */
  at(document, position) {
    const line = (this.ranges.get(document.uri.toString()) || []).filter(r => r.line === position.line);
    return line.find(r => position.character <= r.end) || line[line.length - 1] || null;
  }

  /** Hover shows buttons only, never the value, so a stray mouse cannot reveal anything. */
  provideHover(document, position) {
    const range = this.enabled(document.uri) && this.at(document, position);
    if (!range || (this.peeked && this.peeked.uri === document.uri.toString() && this.peeked.line === range.line && this.peeked.start === range.start)) return null;
    const args = encodeURIComponent(JSON.stringify([document.uri.toString(), range.line, range.start]));
    const fix = this.fixFor && this.fixFor(document, range.line);
    const sep = '&nbsp;&nbsp;·&nbsp;&nbsp;';
    const text = new vscode.MarkdownString(`[$(eye) Show this value](command:ignoreit.peekValue?${args})${sep}[$(copy) Copy](command:ignoreit.copyValue?${args})`
      + (fix ? `${sep}[${fix.label}](command:${fix.command}?${encodeURIComponent(JSON.stringify(fix.args))})` : ''), true);
    text.isTrusted = { enabledCommands: ['ignoreit.peekValue', 'ignoreit.copyValue', 'ignoreit.moveToEnv', 'ignoreit.fixGuide'] };
    return new vscode.Hover(text);
  }

  find(uri, line, start) {
    if (typeof uri !== 'string') uri = null;
    const editor = uri
      ? window.visibleTextEditors.find(e => e.document.uri.toString() === uri)
      : window.activeTextEditor;
    if (!editor) return null;
    const range = uri
      ? (this.ranges.get(uri) || []).find(r => r.line === line && r.start === start)
      : this.at(editor.document, editor.selection.active);
    return range ? { editor, range } : null;
  }

  /** Shows one value until the cursor leaves its line, another editor opens, or the timeout. */
  peek(uri, line, start) {
    const found = this.find(uri, line, start);
    if (!found) return window.showInformationMessage('Put the cursor on a hidden value first.');
    const { editor, range } = found;
    this.peeked = { uri: editor.document.uri.toString(), line: range.line, start: range.start };
    this.update(editor);
    this.autoHide(() => this.unpeek());
  }

  unpeek() {
    if (!this.peeked) return;
    this.peeked = null;
    this.refresh();
  }

  async copy(uri, line, start) {
    const found = this.find(uri, line, start);
    if (!found) return window.showInformationMessage('Put the cursor on a hidden value first.');
    const { editor, range } = found;
    await vscode.env.clipboard.writeText(editor.document.getText(new Range(range.line, range.start, range.line, range.end)));
    window.setStatusBarMessage('$(check) ignoreit: value copied', 2500);
  }

  onSelection(event) {
    const p = this.peeked;
    if (p && (event.textEditor.document.uri.toString() !== p.uri || event.selections[0].active.line !== p.line)) this.unpeek();
  }

  onEditor() {
    if (this.peeked && !(window.activeTextEditor && window.activeTextEditor.document.uri.toString() === this.peeked.uri)) this.unpeek();
    this.context();
  }

  onWindow(state) {
    if (state.focused || !feature(settings(), 'hideOnBlur')) return;
    this.unpeek();
    if (this.shown) this.set(false);
  }

  autoHide(run) {
    clearTimeout(this.hideTimer);
    const seconds = Number(settings().get('hideAgainAfter', 60));
    if (seconds > 0) this.hideTimer = setTimeout(run, seconds * 1000);
  }

  set(shown) {
    this.shown = shown;
    this.peeked = null;
    clearTimeout(this.hideTimer);
    if (shown) this.autoHide(() => this.set(false));
    this.refresh();
    if (this.onChange) this.onChange();
  }

  dispose() {
    this.timers.forEach(clearTimeout);
    clearTimeout(this.hideTimer);
    this.hide.dispose();
    this.dots.dispose();
    this.keyDots.dispose();
  }
}

module.exports = { MaskView };
