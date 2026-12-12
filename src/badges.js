const vscode = require('vscode');
const { feature } = require('./features');
const path = require('path');

const { ThemeColor, EventEmitter, workspace } = vscode;
const settings = uri => workspace.getConfiguration('ignoreit', uri);

/** Marks in the Explorer: exposed files, files with possible secrets, and protected files. */
class Badges {
  constructor(app) {
    this.app = app;
    this.changed = new EventEmitter();
    this.onDidChangeFileDecorations = this.changed.event;
    this.marks = new Map();
  }

  refresh() {
    const marks = new Map();
    const put = (file, mark) => {
      if (!marks.has(file) && feature(settings(vscode.Uri.file(file)), 'explorerBadges')) marks.set(file, mark);
    };
    this.app.problems().forEach(p => put(path.join(p.folder, p.file), {
      badge: '!',
      tooltip: p.tracked ? 'ignoreit: Git tracks this file, so .gitignore cannot protect it' : 'ignoreit: on your list but not ignored',
      color: new ThemeColor('list.errorForeground'),
      propagate: true
    }));
    this.app.staged.forEach((found, folder) => found.forEach(f => put(path.join(folder, f.file), {
      badge: 'S', tooltip: 'ignoreit: staged with a possible secret', color: new ThemeColor('list.warningForeground'), propagate: true
    })));
    this.app.secrets.diagnostics.forEach((uri, list) => {
      if (list.length) put(uri.fsPath, { badge: 'S', tooltip: `ignoreit: ${list.length} possible secret(s)`, color: new ThemeColor('list.warningForeground'), propagate: true });
    });
    this.app.results.forEach((result, folder) => (result.safe || []).forEach(file => put(path.join(folder, file.replace(/\/$/, '')), {
      badge: '✓',
      tooltip: 'ignoreit: protected, Git ignores this',
      color: new ThemeColor('charts.green')
    })));

    const changed = [...new Set([...this.marks.keys(), ...marks.keys()])]
      .filter(file => JSON.stringify(this.marks.get(file)) !== JSON.stringify(marks.get(file)));
    this.marks = marks;
    if (changed.length) this.changed.fire(changed.map(file => vscode.Uri.file(file)));
  }

  provideFileDecoration(uri) {
    if (uri.scheme !== 'file') return undefined;
    const mark = this.marks.get(uri.fsPath);
    if (!mark) return undefined;
    const decoration = new vscode.FileDecoration(mark.badge, mark.tooltip, mark.color);
    // Folders show a dot when something inside them is exposed.
    decoration.propagate = Boolean(mark.propagate);
    return decoration;
  }

  dispose() {
    this.changed.dispose();
  }
}

module.exports = { Badges };
