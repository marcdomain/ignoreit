const vscode = require('vscode');
const { hiddenRanges, isEnvFile, DEFAULT_FILES } = require('./mask');
const { normalize } = require('./patterns');

const { window, workspace, commands, Range, ThemeColor } = vscode;
const settings = uri => workspace.getConfiguration('ignoreit', uri);

/** Hides secret values on screen, so they do not leak in screen shares, streams or screenshots. */
class MaskView {
  constructor() {
    this.shown = false;
    this.timers = new Map();
    // The value takes no space, and dots are drawn in its place.
    this.hide = window.createTextEditorDecorationType({ textDecoration: 'none; display: none;' });
    const dots = color => window.createTextEditorDecorationType({ before: { contentText: '••••••••', color: new ThemeColor(color) } });
    this.dots = dots('descriptionForeground');
    // A recognised key is hidden too, so its dots take the warning colour instead of a squiggle.
    this.keyDots = dots('editorWarning.foreground');
    this.counts = new Map();
  }

  enabled(uri) {
    return !this.shown && settings(uri).get('hideValues') !== false;
  }

  update(editor) {
    const { document } = editor;
    const files = normalize(settings(document.uri).get('hideValuesIn', DEFAULT_FILES));
    const ranges = this.enabled(document.uri) ? hiddenRanges(document.getText(), document.uri.path, { files }) : [];
    this.counts.set(document.uri.toString(), ranges.length);
    editor.setDecorations(this.hide, ranges.map(r => new Range(r.line, r.start, r.line, r.end)));
    const at = list => list.map(r => new Range(r.line, r.start, r.line, r.start));
    editor.setDecorations(this.dots, at(ranges.filter(r => !r.secret)));
    editor.setDecorations(this.keyDots, at(ranges.filter(r => r.secret)));
  }

  /** Redraws every visible editor and updates the eye button. */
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
    const relevant = Boolean(doc) && settings(doc.uri).get('hideValues') !== false
      && (isEnvFile(doc.uri.path) || this.shown || (this.counts.get(doc.uri.toString()) || 0) > 0);
    commands.executeCommand('setContext', 'ignoreit.canHideValues', relevant);
    commands.executeCommand('setContext', 'ignoreit.valuesShown', this.shown);
  }

  set(shown) {
    this.shown = shown;
    this.refresh();
    if (this.onChange) this.onChange();
  }

  dispose() {
    this.timers.forEach(clearTimeout);
    this.hide.dispose();
    this.dots.dispose();
    this.keyDots.dispose();
  }
}

module.exports = { MaskView };
