const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { revokePage } = require('./revoke');
const { hiding } = require('./features');

const { TreeItem, TreeItemCollapsibleState: State, ThemeIcon, ThemeColor } = vscode;
const icon = (id, color) => new ThemeIcon(id, color && new ThemeColor(color));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const ago = time => {
  const days = Math.floor((Date.now() - time) / 86400000);
  if (days < 1) return 'today';
  if (days < 60) return plural(days, 'day') + ' ago';
  if (days < 730) return plural(Math.floor(days / 30), 'month') + ' ago';
  return plural(Math.floor(days / 365), 'year') + ' ago';
};

const ACTIONS = [
  ['ignoreit.setup', 'Suggest ignore rules', 'lightbulb', 'Rules that fit this type of project'],
  ['ignoreit.clean', 'Clean up .gitignore', 'sparkle', 'Remove repeated rules, after a preview'],
  ['ignoreit.scanSecrets', 'Scan all files for secrets', 'search', 'Check every file Git would commit'],
  ['ignoreit.scanHistory', 'Scan Git history for secrets', 'history', 'Check every commit on every branch'],
  ['ignoreit.blockAiTools', 'Keep AI tools away from secrets', 'shield', 'Choose AI tools, such as Claude Code or Cursor, that must not read the files on your list'],
  ['ignoreit.suggestIgnoreAi', 'Suggest ignore rules with AI', 'sparkle', 'Your AI model looks at untracked file names and suggests rules. Only names are sent', 'ai'],
  ['ignoreit.describeExample', 'Describe .env.example with AI', 'sparkle', 'Adds a comment to each variable. Only the names are sent', 'ai'],
  ['ignoreit.openWalkthrough', 'Get started', 'rocket', 'A short tour of what ignoreit does'],
  ['ignoreit.shareSettings', 'Share settings with your team', 'organization', 'Save your ignore list and checks in .vscode/settings.json, so everyone on this project gets them'],
  ['extension.ignoreit', 'Check now', 'refresh', 'Run the ignore check again'],
  ['ignoreit.openSettings', 'Settings', 'settings-gear', 'Your ignore list and options'],
  ['ignoreit.help', 'Help', 'question', 'Get started, read the guide, report a problem or suggest a feature']
];

/** The ignoreit sidebar: what is exposed, what was found, and buttons for every action. */
class ProtectionTree {
  constructor(app) {
    this.app = app;
    this.changed = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.changed.event;
  }

  /** Redraws only when something shown changed, so a click is never lost to a redraw. */
  refresh() {
    const snapshot = this.snapshot();
    if (snapshot === this.last) return;
    this.last = snapshot;
    this.changed.fire();
  }

  snapshot() {
    const walk = nodes => nodes.map(({ item, children }) => [
      item.id, item.label, item.description, item.contextValue, item.tooltip,
      item.iconPath && item.iconPath.id, item.iconPath && item.iconPath.color && item.iconPath.color.id,
      item.command && JSON.stringify(item.command.arguments || []), children ? walk(children) : null
    ]);
    try {
      return JSON.stringify(walk(this.getChildren()));
    } catch (_) {
      return String(Math.random()); // always redraw if the state cannot be read
    }
  }

  getTreeItem(node) {
    return node.item;
  }

  getChildren(node) {
    if (node) return node.children || [];
    const projects = [...this.app.results.keys()];
    if (!projects.length) return [];
    if (projects.length === 1) return this.project(projects[0]);
    return projects.map(folder => {
      const exposed = this.exposed(folder).length;
      const item = new TreeItem(path.basename(folder), State.Expanded);
      item.iconPath = exposed ? icon('shield', 'errorForeground') : icon('shield', 'charts.green');
      item.description = exposed ? plural(exposed, 'file') + ' exposed' : 'protected';
      return { item, children: this.project(folder) };
    });
  }

  exposed(folder) {
    return this.app.problems().filter(p => p.folder === folder);
  }

  section(folder, label, children, emptyText, iconId) {
    const item = new TreeItem(label, children.length ? State.Expanded : State.None);
    // VS Code remembers whether a node is open by its id. A new id when items first appear
    // makes the section open by itself instead of staying closed.
    item.id = `${folder}|${label}|${children.length ? 'items' : 'empty'}`;
    item.description = children.length ? String(children.length) : emptyText;
    item.iconPath = icon(iconId);
    return { item, children };
  }

  project(folder) {
    const exposed = this.exposed(folder);
    const result = this.app.results.get(folder);

    const status = new TreeItem(exposed.length ? `${plural(exposed.length, 'file')} exposed: click to fix` : 'All protected');
    status.iconPath = exposed.length ? icon('shield', 'errorForeground') : icon('pass-filled', 'charts.green');
    status.command = { command: 'ignoreit.showStatus', title: 'Show' };
    status.tooltip = 'Files on your ignoreit list that Git could commit';

    const files = exposed.map(p => {
      const uri = vscode.Uri.file(path.join(folder, p.file));
      const item = new TreeItem(uri);
      item.label = path.basename(p.file);
      item.description = `${path.dirname(p.file) === '.' ? '' : path.dirname(p.file) + ' · '}${p.tracked ? 'tracked' : 'not ignored'}`;
      item.id = `${folder}|file|${p.file}`;
      item.tooltip = p.tracked ? 'Git already tracks this file, so .gitignore cannot protect it' : 'This file is on your list but not ignored';
      item.contextValue = p.tracked ? 'exposedTracked' : 'exposedUntracked';
      item.command = { command: 'ignoreit.fixExposed', title: 'Fix', arguments: [{ folder, file: p.file, tracked: p.tracked }] };
      return { item, folder, file: p.file, tracked: p.tracked };
    });

    const secrets = [];
    this.app.secrets.diagnostics.forEach((uri, list) => {
      if (!uri.fsPath.startsWith(folder + path.sep)) return;
      list.forEach(d => {
        const rule = d.message.replace(/^Possible (.*?)\..*$/, '$1');
        const item = new TreeItem(rule);
        item.iconPath = icon('key', 'list.warningForeground');
        item.description = `${path.relative(folder, uri.fsPath)}:${d.range.start.line + 1}`;
        item.tooltip = d.message;
        item.contextValue = revokePage(rule) ? 'secretRevocable' : 'secret';
        item.command = { command: 'vscode.open', title: 'Open', arguments: [uri, { selection: d.range }] };
        secrets.push({ item, rule });
      });
    });

    const staged = (this.app.staged.get(folder) || []).map(f => {
      const uri = vscode.Uri.file(path.join(folder, f.file));
      const item = new TreeItem(f.rule);
      item.iconPath = icon('git-commit', 'list.warningForeground');
      item.description = f.line ? `${f.file}:${f.line}` : f.file;
      item.tooltip = 'Staged for the next commit. Once committed, it stays in Git history.';
      item.contextValue = 'staged';
      item.command = { command: 'vscode.open', title: 'Open', arguments: [uri, f.line ? { selection: new vscode.Range(f.line - 1, 0, f.line - 1, 0) } : {}] };
      return { item, folder, file: f.file };
    });

    const shipped = ((result && result.shipped) || []).map(target => {
      const item = new TreeItem(target.patterns.join(', '));
      item.iconPath = icon('package', 'list.errorForeground');
      item.description = `${target.tool} · click to add to ${target.name}`;
      item.tooltip = `Ignored by Git, but still packed into your ${target.tool}: ${target.files.slice(0, 5).join(', ')}`;
      item.command = { command: 'ignoreit.fixShipped', title: 'Fix', arguments: [{ folder, target }] };
      return { item };
    });

    const missing = ((result && result.missing) || []).map(m => {
      const item = new TreeItem(m.keys.join(', '));
      item.iconPath = icon('symbol-variable');
      item.description = path.relative(folder, m.file);
      item.description = `missing from ${path.relative(folder, m.file)}`;
      item.tooltip = `In .env.example but missing from ${path.relative(folder, m.file)}. Click to open it.`;
      item.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(m.file)] };
      return { item };
    }).concat(((result && result.extra) || []).map(m => {
      const item = new TreeItem(m.keys.join(', '));
      item.iconPath = icon('symbol-variable', 'list.warningForeground');
      item.description = `not in ${path.relative(folder, m.file)}.example · click to add`;
      item.tooltip = `In ${path.relative(folder, m.file)} but not in .env.example, so teammates won't know to set ${m.keys.length > 1 ? 'them' : 'it'}. Click to add the names (never the values).`;
      item.command = { command: 'ignoreit.addToExample', title: 'Add', arguments: [m] };
      return { item };
    }));

    const past = this.app.historyOf(folder).map(finding => {
      const item = new TreeItem(finding.rule);
      const page = revokePage(finding.rule);
      item.iconPath = icon('history', 'list.warningForeground');
      item.description = `${finding.file} · ${finding.commit.slice(0, 7)} · ${ago(finding.time)}`;
      item.tooltip = `Added to ${finding.file} in commit ${finding.commit.slice(0, 7)}. Old commits keep it even after the file is `
        + `ignored or deleted, so revoke it${page ? ` at ${page.site}` : ''}. Click to see the commit.`;
      item.id = `${folder}|history|${finding.file}|${finding.hash || finding.commit + finding.line}`;
      item.contextValue = page ? 'historyRevocable' : 'history';
      item.command = { command: 'ignoreit.openHistory', title: 'Open', arguments: [{ folder, finding }] };
      return { item, folder, finding, rule: finding.rule, hash: finding.hash };
    });

    const hidingOn = hiding(vscode.workspace.getConfiguration('ignoreit'));
    const shown = this.app.mask.shown || !hidingOn;
    const values = new TreeItem('Values on screen');
    values.description = shown ? 'shown' : 'hidden';
    values.tooltip = shown ? 'Secret values are visible. Click to hide them.' : 'Secret values are hidden, so they are safe to screen share. Click to show them, or hover a value to show just that one.';
    values.iconPath = shown ? icon('eye') : icon('eye-closed', 'charts.green');
    values.contextValue = shown ? 'valuesShown' : 'valuesHidden';
    values.command = { command: !hidingOn ? 'ignoreit.toggleHiding' : shown ? 'ignoreit.hideValues' : 'ignoreit.showValues', title: 'Toggle' };
    if (!hidingOn) {
      values.description = 'shown, hiding off';
      values.tooltip = 'Secret values show normally. Click to hide them as dots, for example before you share your screen. Or click Secrets shown in the status bar.';
    }

    const aiFiles = (vscode.workspace.getConfiguration('ignoreit', vscode.Uri.file(folder)).get('aiIgnoreFiles') || [])
      .filter(name => fs.existsSync(path.join(folder, name)));
    const tools = (result && result.tools) || [];
    const ai = new TreeItem('AI tools');
    ai.description = tools.length ? `${tools.join(', ')} blocked` : aiFiles.length ? aiFiles.join(', ') : 'nothing to hide yet';
    ai.tooltip = `${tools.length ? `${tools.join(', ')} can't read the files on your list.` : 'Your ignore list is kept in AI ignore files, so AI assistants do not read your secrets.'}`
      + `${aiFiles.length ? `\nFiles: ${aiFiles.join(', ')}` : ''}\nClick to choose AI tools.`;
    ai.iconPath = tools.length || aiFiles.length ? icon('shield', 'charts.green') : icon('shield');
    ai.command = { command: 'ignoreit.blockAiTools', title: 'Choose AI tools', arguments: [folder] };

    const on = this.app.guardOn(folder);
    const guard = new TreeItem('Commit guard');
    guard.description = on ? 'on' : 'off';
    guard.tooltip = on ? 'Commits with secrets are blocked. Click to turn off.' : 'Click to block commits that contain secrets';
    guard.iconPath = on ? icon('lock', 'charts.green') : icon('unlock');
    guard.contextValue = on ? 'guardOn' : 'guardOff';
    guard.command = { command: on ? 'ignoreit.disableGuard' : 'ignoreit.enableGuard', title: 'Toggle', arguments: [folder] };

    const actions = ACTIONS.filter(a => a[4] !== 'ai' || this.app.ai.ready).map(([command, label, iconId, tooltip]) => {
      const item = new TreeItem(label);
      item.iconPath = icon(iconId);
      item.tooltip = tooltip;
      item.command = { command, title: label, arguments: [folder] };
      return { item };
    });

    return [
      { item: status },
      this.section(folder, 'Exposed files', files, 'none', 'file-symlink-file'),
      ...(staged.length ? [this.section(folder, 'Staged with secrets', staged, 'none', 'git-commit')] : []),
      ...(shipped.length ? [this.section(folder, 'Packed into builds', shipped, 'none', 'package')] : []),
      this.section(folder, 'Possible secrets', secrets, 'none', 'key'),
      this.section(folder, 'Secrets in Git history', past, this.app.historyChecked(folder) ? 'none' : this.app.historySkipped.has(folder) ? 'large history: scan from Actions' : 'not checked yet', 'history'),
      this.section(folder, '.env variables', missing, 'in sync', 'symbol-variable'),
      { item: guard },
      { item: values },
      { item: ai },
      { item: Object.assign(new TreeItem('Actions', State.Expanded), { iconPath: icon('tools'), id: `${folder}|actions` }), children: actions }
    ];
  }
}

module.exports = { ProtectionTree, plural };
