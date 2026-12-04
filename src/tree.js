const vscode = require('vscode');
const path = require('path');

const { TreeItem, TreeItemCollapsibleState: State, ThemeIcon, ThemeColor } = vscode;
const icon = (id, color) => new ThemeIcon(id, color && new ThemeColor(color));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const ACTIONS = [
  ['ignoreit.setup', 'Suggest ignore rules', 'lightbulb', 'Rules that fit this type of project'],
  ['ignoreit.clean', 'Clean up .gitignore', 'sparkle', 'Remove repeated rules, after a preview'],
  ['ignoreit.scanSecrets', 'Scan all files for secrets', 'search', 'Check every file Git would commit'],
  ['extension.ignoreit', 'Check now', 'refresh', 'Run the ignore check again'],
  ['ignoreit.openSettings', 'Settings', 'settings-gear', 'Your ignore list and options']
];

/** The ignoreit sidebar: what is exposed, what was found, and buttons for every action. */
class ProtectionTree {
  constructor(app) {
    this.app = app;
    this.changed = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.changed.event;
  }

  refresh() {
    this.changed.fire();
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
        const item = new TreeItem(d.message.replace(/^Possible (.*?)\..*$/, '$1'));
        item.iconPath = icon('key', 'list.warningForeground');
        item.description = `${path.relative(folder, uri.fsPath)}:${d.range.start.line + 1}`;
        item.tooltip = d.message;
        item.command = { command: 'vscode.open', title: 'Open', arguments: [uri, { selection: d.range }] };
        secrets.push({ item });
      });
    });

    const missing = ((result && result.missing) || []).map(m => {
      const item = new TreeItem(m.keys.join(', '));
      item.iconPath = icon('symbol-variable');
      item.description = path.relative(folder, m.file);
      item.tooltip = `In .env.example but missing from ${path.relative(folder, m.file)}`;
      item.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(m.file)] };
      return { item };
    });

    const on = this.app.guardOn(folder);
    const guard = new TreeItem('Commit guard');
    guard.description = on ? 'on' : 'off';
    guard.tooltip = on ? 'Commits with secrets are blocked. Click to turn off.' : 'Click to block commits that contain secrets';
    guard.iconPath = on ? icon('lock', 'charts.green') : icon('unlock');
    guard.contextValue = on ? 'guardOn' : 'guardOff';
    guard.command = { command: on ? 'ignoreit.disableGuard' : 'ignoreit.enableGuard', title: 'Toggle', arguments: [folder] };

    const actions = ACTIONS.map(([command, label, iconId, tooltip]) => {
      const item = new TreeItem(label);
      item.iconPath = icon(iconId);
      item.tooltip = tooltip;
      item.command = { command, title: label, arguments: [folder] };
      return { item };
    });

    return [
      { item: status },
      this.section(folder, 'Exposed files', files, 'none', 'file-symlink-file'),
      this.section(folder, 'Possible secrets', secrets, 'none', 'key'),
      this.section(folder, 'Missing .env variables', missing, 'none', 'symbol-variable'),
      { item: guard },
      { item: Object.assign(new TreeItem('Actions', State.Expanded), { iconPath: icon('tools'), id: `${folder}|actions` }), children: actions }
    ];
  }
}

module.exports = { ProtectionTree, plural };
