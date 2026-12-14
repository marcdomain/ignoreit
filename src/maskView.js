const vscode = require('vscode');
const { feature } = require('./features');
const { hiddenRanges, isEnvFile, DEFAULT_FILES } = require('./mask');
const { normalize } = require('./patterns');

const { window, workspace, commands, Range, ThemeColor } = vscode;
const settings = uri => workspace.getConfiguration('ignoreit', uri);
const CLICK = process.platform === 'darwin' ? 'Cmd+click' : 'Ctrl+click';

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
    this.cursor = null;
    this.hintsChanged = new vscode.EventEmitter();
    this.onDidChangeInlayHints = this.hintsChanged.event;
    this.onDidChangeCodeLenses = this.hintsChanged.event;
  }

  /** Buttons go inside the line when VS Code can show them there, so nothing covers the line above. */
  inline() {
    const mode = workspace.getConfiguration('editor.inlayHints').get('enabled', 'on');
    return Boolean(vscode.languages.registerInlayHintsProvider) && mode !== 'off' && mode !== 'offUnlessPressed';
  }

  /** Show | Copy | a fix for a flagged key, for each hidden value on the cursor's line, as [{range, buttons}]. */
  buttons(document) {
    const editor = window.activeTextEditor;
    if (!editor || editor.document !== document || !this.enabled(document.uri)) return [];
    const line = editor.selection.active.line;
    const key = document.uri.toString();
    const fix = this.fixFor && this.fixFor(document, line);
    const button = (label, tooltip, command, args) => ({ label, tooltip, command, args });
    return (this.ranges.get(key) || []).filter(r => r.line === line).map((r, i, all) => {
      const args = [key, r.line, r.start];
      const open = this.peeked && this.peeked.uri === key && this.peeked.line === r.line && this.peeked.start === r.start;
      const buttons = [
        open ? button('Hide', 'hide this value again', 'ignoreit.hideValue', []) : button('Show', 'show this value until you leave the line', 'ignoreit.peekValue', args),
        button('Copy', 'copy this value without showing it', 'ignoreit.copyValue', args)
      ];
      if (fix && i === all.length - 1) {
        const guide = fix.command === 'ignoreit.fixGuide';
        buttons.push(button(guide ? 'How to fix' : 'Move to .env', guide ? 'see how to fix this' : 'move this secret to .env', fix.command, fix.args));
      }
      return { range: r, buttons };
    });
  }

  /** The same buttons right after each value. VS Code runs these only on Cmd/Ctrl+click. */
  provideInlayHints(document) {
    if (!this.inline()) return [];
    return this.buttons(document).map(({ range: r, buttons }) => {
      const parts = buttons.map(b => ({ value: b.label, tooltip: `${CLICK} to ${b.tooltip}`, command: { command: b.command, title: b.label, arguments: b.args } }));
      // The gap and bars have no command, so only the words are clickable.
      const hint = new vscode.InlayHint(new vscode.Position(r.line, r.end), [{ value: '\u2003' }, ...[].concat(...parts.map((p, n) => (n ? [{ value: '  |  ' }, p] : [p])))]);
      hint.paddingLeft = true;
      return hint;
    });
  }

  /** The same buttons above the cursor's line, where a plain click runs them. */
  provideCodeLenses(document) {
    const found = this.buttons(document);
    const name = (label, n) => (found.length > 1 && label !== 'Move to .env' && label !== 'How to fix' ? `${label} ${n + 1}` : label);
    return [].concat(...found.map(({ range: r, buttons }, n) => buttons.map(b => new vscode.CodeLens(new Range(r.line, 0, r.line, 0),
      { title: name(b.label, n), tooltip: b.tooltip[0].toUpperCase() + b.tooltip.slice(1), command: b.command, arguments: b.args }))));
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
    this.hintsChanged.fire();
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
    if (this.inline()) return null;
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
    const here = `${event.textEditor.document.uri.toString()}:${event.selections[0].active.line}`;
    if (here !== this.cursor) {
      this.cursor = here;
      this.hintsChanged.fire();
    }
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
    this.hintsChanged.dispose();
  }
}

module.exports = { MaskView };
