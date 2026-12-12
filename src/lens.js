const vscode = require('vscode');
const { feature } = require('./features');
const path = require('path');
const git = require('./git');
const { rulesOf } = require('./patterns');
const { ruleStats, describe, count } = require('./rules');

const { workspace, EventEmitter, CodeLens, Range } = vscode;
const settings = uri => workspace.getConfiguration('ignoreit', uri);
const clean = line => (rulesOf(line)[0] || '');

/** Shows above each .gitignore rule what it matches right now. */
class RuleLens {
  constructor() {
    this.changed = new EventEmitter();
    this.onDidChangeCodeLenses = this.changed.event;
    this.cache = new Map();
  }

  /** Called after every scan, since files may have appeared or rules changed. */
  refresh() {
    this.cache.clear();
    this.changed.fire();
  }

  stats(root) {
    if (!this.cache.has(root)) {
      const pending = ruleStats(root);
      pending.catch(() => this.cache.delete(root));
      this.cache.set(root, pending);
    }
    return this.cache.get(root);
  }

  async provideCodeLenses(document) {
    if (document.uri.scheme !== 'file' || !feature(settings(document.uri), 'codeLens')) return [];
    let root;
    let stats;
    try {
      ({ root } = await git.locate(document.uri.fsPath));
      stats = await this.stats(root);
    } catch (_) {
      return []; // not in a Git repository
    }
    const source = path.relative(root, document.uri.fsPath).split(path.sep).join('/');
    const lines = document.getText().split(/\r?\n/).map(clean);
    // A rule only matters where no later copy of it exists, since the last match wins.
    const dirty = document.isDirty;
    return [].concat(...lines.map((rule, i) => {
      if (!rule) return [];
      const at = new Range(i, 0, i, 0);
      const lens = (title, tooltip, command, args = []) => new CodeLens(at, { title, tooltip, command, arguments: args });
      const later = lines.indexOf(rule, i + 1);
      if (later !== -1) return [lens(`$(copy) repeated on line ${later + 1}, so this line has no effect`, 'Clean up .gitignore', 'ignoreit.clean', [root])];
      if (dirty) return [];
      const entry = stats.get(`${source}:${i + 1}`);
      // Most rules match nothing in a given project, such as node_modules/ before an install, so they stay quiet.
      if (!entry) return [];
      const out = [];
      if (entry.ignored.length) out.push(lens(`$(eye-closed) ignores ${describe(entry.ignored)}`, 'Show what this rule ignores', 'ignoreit.ruleFiles', [root, entry.ignored, 'ignored']));
      if (entry.kept.length) out.push(lens(`$(eye) keeps ${describe(entry.kept)}`, 'Show what this rule keeps', 'ignoreit.ruleFiles', [root, entry.kept, 'kept']));
      if (entry.tracked.length) out.push(lens(`$(warning) ${count(entry.tracked.length, 'tracked file')} still committed`, 'Git tracks these, so this rule cannot protect them. Click to stop tracking.', 'ignoreit.ruleFiles', [root, entry.tracked, 'tracked']));
      return out;
    }));
  }

  dispose() {
    this.changed.dispose();
  }
}

module.exports = { RuleLens };
