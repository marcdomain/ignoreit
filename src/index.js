const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const git = require('./git');
const guard = require('./guard');
const patterns = require('./patterns');
const { scanFolder, addRules, dropRules, read } = require('./scan');
const { SecretWatch } = require('./secretWatch');
const { ProtectionTree, plural } = require('./tree');
const { suggest } = require('./templates');

const { window, workspace, commands } = vscode;
const settings = uri => workspace.getConfiguration('ignoreit', uri);
const folders = () => (workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file');
const summary = files => files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '');

class Ignoreit {
  constructor(context) {
    this.state = context.workspaceState;
    this.secrets = new SecretWatch(this.state);
    this.envDiagnostics = vscode.languages.createDiagnosticCollection('ignoreit-env');
    this.status = window.createStatusBarItem(vscode.StatusBarAlignment.Left);
    this.status.command = 'ignoreit.showStatus';
    this.results = new Map();
    this.running = new Map();
    this.warned = new Set();
    this.timer = null;
    this.lastError = '';
    this.previews = new Map();
    this.tree = new ProtectionTree(this);
    this.view = window.createTreeView('ignoreit.protection', { treeDataProvider: this.tree, showCollapseAll: false });
    this.secrets.diagnostics.onChange = () => this.refreshView();
  }

  guardOn(folder) {
    return guard.isInstalled(folder);
  }

  /** Redraws the sidebar and its badge. */
  refreshView() {
    this.tree.refresh();
    const count = this.problems().length;
    // The badge needs VS Code 1.72; older versions simply do not show it.
    this.view.badge = count ? { value: count, tooltip: `${plural(count, 'file')} exposed` } : undefined;
    commands.executeCommand('setContext', 'ignoreit.hasRepo', this.results.size > 0);
  }

  /** Per-project remembered lists, such as undone rules. */
  recall(name, folder) {
    return (this.state.get(name, {})[folder]) || [];
  }

  async remember(name, folder, values) {
    const all = this.state.get(name, {});
    await this.state.update(name, { ...all, [folder]: [...new Set([...(all[folder] || []), ...values])] });
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.scanAll(false), 800);
  }

  async scanAll(manual) {
    if (manual && !folders().length) return window.showErrorMessage('No workspace folder found');
    const open = new Set(folders().map(f => f.uri.fsPath));
    [...this.results.keys()].filter(f => !open.has(f)).forEach(f => this.results.delete(f));
    try {
      await Promise.all(folders().map(folder => this.scan(folder)));
      this.lastError = '';
    } catch (error) {
      // Background scans repeat, so the same problem is only reported once.
      if (manual || error.message !== this.lastError) window.showErrorMessage(`ignoreit: ${error.message}`);
      this.lastError = error.message;
    }
    this.render();
  }

  /** Scans of one project never overlap; a request made during a scan runs right after it. */
  scan(folder) {
    const key = folder.uri.fsPath;
    const next = (this.running.get(key) || Promise.resolve()).catch(() => {}).then(() => this.scanNow(folder));
    this.running.set(key, next);
    return next;
  }

  async scanNow(folder) {
    const key = folder.uri.fsPath;
    const config = settings(folder.uri);
    const result = await scanFolder(key, {
      array: config.get('array'),
      updateEnvExample: config.get('updateEnvExample'),
      additionalFiles: config.get('additionalFiles'),
      suppressed: this.recall('undone', key)
    });
    if (!result) return this.results.delete(key);
    const accepted = new Set(this.recall('acceptedTracked', key));
    result.tracked = result.tracked.filter(file => !accepted.has(file));
    this.results.set(key, result);

    if (result.added.length) this.announce(path.join(key, '.gitignore'), key, result.added);
    Object.entries(result.extras).forEach(([name, rules]) => this.announce(path.join(key, name), key, rules));
    this.warnTracked(key, result.tracked);
  }

  /** Not awaited by scans: a notification can stay open for a long time. */
  async announce(file, folder, rules) {
    try {
      const choice = await window.showInformationMessage(`${rules.join(', ')} added to ${path.basename(file)}`, 'Undo');
      if (choice !== 'Undo') return;
      // .dockerignore rules are prefixed, so strip that to get back to the setting's pattern.
      await this.remember('undone', folder, rules.map(r => r.replace(/^\*\*\//, '')));
      dropRules(file, rules);
      this.schedule();
    } catch (error) {
      window.showErrorMessage(`ignoreit: ${error.message}`);
    }
  }

  async warnTracked(folder, files) {
    const fresh = files.filter(file => !this.warned.has(path.join(folder, file)));
    if (!fresh.length) return;
    fresh.forEach(file => this.warned.add(path.join(folder, file)));
    try {
      const choice = await window.showWarningMessage(
        `Git already tracks ${summary(fresh)}, so .gitignore can't protect ${fresh.length > 1 ? 'them' : 'it'}.`,
        'Stop tracking', "Don't warn again");
      if (choice === 'Stop tracking') await this.stopTracking(folder, fresh);
      if (choice === "Don't warn again") {
        await this.remember('acceptedTracked', folder, fresh);
        this.schedule();
      }
    } catch (error) {
      window.showErrorMessage(`ignoreit: ${error.message}`);
    }
  }

  async stopTracking(root, files) {
    const choice = await window.showWarningMessage(`Stop tracking ${summary(files)}?`, {
      modal: true,
      detail: 'Your copy stays on disk. After you commit and push, teammates who pull will have their copy deleted. '
        + 'Old commits still contain the contents, so replace any secret that was pushed.'
    }, 'Stop tracking');
    if (choice !== 'Stop tracking') return;
    await git.stopTracking(root, files);
    window.showInformationMessage(`Stopped tracking ${summary(files)}. Commit to finish.`);
    this.schedule();
  }

  render() {
    this.refreshView();
    if (!this.results.size) {
      this.envDiagnostics.clear();
      return this.status.hide();
    }
    const count = this.problems().length;
    this.status.text = count ? `$(shield) ${count} exposed` : '$(shield) Protected';
    this.status.tooltip = count ? 'ignoreit: files on your list are not protected' : 'ignoreit: every file on your list is ignored';
    this.status.color = count ? undefined : new vscode.ThemeColor('charts.green');
    this.status.backgroundColor = count ? new vscode.ThemeColor('statusBarItem.errorBackground') : undefined;
    this.status.show();

    this.envDiagnostics.clear();
    this.results.forEach((result, folder) => {
      if (!settings(vscode.Uri.file(folder)).get('checkEnv')) return;
      result.missing.forEach(({ file, keys }) => {
        const item = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0),
          `Missing variables listed in .env.example: ${keys.join(', ')}`, vscode.DiagnosticSeverity.Information);
        item.source = 'ignoreit';
        this.envDiagnostics.set(vscode.Uri.file(file), [item]);
      });
    });
  }

  problems() {
    return [].concat(...[...this.results].map(([folder, r]) => [
      ...r.tracked.map(file => ({ folder, file, tracked: true })),
      ...r.exposed.map(file => ({ folder, file, tracked: false }))
    ]));
  }

  /** The shield's menu: exposed files first, then every action. */
  async showStatus() {
    const separator = label => ({ label, kind: vscode.QuickPickItemKind ? vscode.QuickPickItemKind.Separator : undefined, run: null });
    const many = this.results.size > 1;
    const files = this.problems().map(p => ({
      label: `$(${p.tracked ? 'git-commit' : 'file'}) ${p.file}`,
      description: `${many ? path.basename(p.folder) + ' · ' : ''}${p.tracked ? 'tracked by Git: select to stop tracking' : 'not ignored: select to ignore'}`,
      run: () => this.fixExposed(p)
    }));
    const guards = [...this.results.keys()].map(folder => {
      const on = this.guardOn(folder);
      return {
        label: `$(${on ? 'lock' : 'unlock'}) Commit guard: ${on ? 'on' : 'off'}`,
        description: `${many ? path.basename(folder) + ' · ' : ''}select to turn ${on ? 'off' : 'on'}`,
        run: () => this.setGuard(!on, folder)
      };
    });
    const action = (icon, label, description, run) => ({ label: `$(${icon}) ${label}`, description, run });
    const items = [
      separator(files.length ? `${plural(files.length, 'file')} exposed` : 'Every file on your list is protected'),
      ...files,
      separator('Actions'),
      action('lightbulb', 'Suggest ignore rules', 'for this type of project', () => this.setup()),
      action('sparkle', 'Clean up .gitignore', 'remove repeated rules, after a preview', () => this.clean()),
      action('search', 'Scan all files for secrets', 'everything Git would commit', () => this.scanSecrets()),
      ...guards,
      action('list-tree', 'Open the ignoreit panel', '', () => commands.executeCommand('ignoreit.protection.focus')),
      action('settings-gear', 'Settings', 'your ignore list and options', () => this.openSettings())
    ];
    const item = await window.showQuickPick(items, { placeHolder: 'ignoreit: select a file to protect it, or an action', matchOnDescription: true });
    if (item && item.run) await item.run();
  }

  async fixExposed(problem) {
    if (problem.tracked) return this.stopTracking(problem.folder, [problem.file]);
    return this.ignore(vscode.Uri.file(path.join(problem.folder, problem.file)), 'file');
  }

  openSettings() {
    return commands.executeCommand('workbench.action.openSettings', '@ext:marcdomain.ignoreit');
  }

  target(input) {
    // Commands get a Uri from menus, or a node when clicked in the ignoreit panel.
    const uri = input && !(input instanceof vscode.Uri) ? input.resourceUri || (input.item && input.item.resourceUri) : input;
    const target = uri || (window.activeTextEditor && window.activeTextEditor.document.uri);
    if (!target || target.scheme !== 'file') throw new Error('Open or select a file first.');
    return target.fsPath;
  }

  async pickFolder(chosen) {
    if (typeof chosen === 'string' && this.results.has(chosen)) return chosen;
    const list = folders().filter(f => fs.existsSync(path.join(f.uri.fsPath, '.git')));
    if (!list.length) throw new Error('No Git repository found.');
    if (list.length === 1) return list[0].uri.fsPath;
    const item = await window.showQuickPick(list.map(f => ({ label: f.name, folder: f.uri.fsPath })), { placeHolder: 'Choose a project' });
    return item && item.folder;
  }

  async ignore(uri, kind, local) {
    const file = this.target(uri);
    const { root, relative } = await git.locate(file);
    const isDir = fs.lstatSync(file).isDirectory();
    let rule = patterns.literalRule(relative, isDir);
    if (kind === 'folder' && !isDir) {
      const parent = path.posix.dirname(relative);
      if (parent === '.') throw new Error('This file is at the project root, so there is no folder to ignore.');
      rule = patterns.literalRule(parent, true);
    }
    if (kind === 'type') {
      rule = isDir ? null : patterns.typeRule(path.basename(file));
      if (!rule) throw new Error('This file has no extension.');
    }
    const destination = local ? await git.gitPath(root, 'info/exclude') : path.join(root, '.gitignore');
    const added = addRules(destination, [rule]);
    if (added.length) {
      window.showInformationMessage(`${rule} added to ${local ? 'your personal ignore list' : '.gitignore'}`, 'Undo').then(choice => {
        if (choice !== 'Undo') return;
        dropRules(destination, added);
        this.schedule();
      }).then(undefined, error => window.showErrorMessage(`ignoreit: ${error.message}`));
    } else window.showInformationMessage(`${rule} is already listed.`);

    const affected = (await git.tracked(root)).filter(patterns.compile(rule));
    if (affected.length) {
      affected.forEach(f => this.warned.delete(path.join(root, f)));
      this.warnTracked(root, affected);
    }
    this.schedule();
  }

  async why(uri) {
    const file = this.target(uri);
    const { root, relative } = await git.locate(file);
    const isDir = fs.lstatSync(file).isDirectory();
    const rule = (await git.checkIgnore(root, [relative])).get(relative);
    if (!rule) return window.showInformationMessage(`${relative} is not ignored.`);
    const tracked = !isDir && await git.isTracked(root, relative);
    const verdict = git.isIgnored(rule) ? (tracked ? 'matches an ignore rule, but Git already tracks it' : 'is ignored') : 'is not ignored';
    const choice = await window.showInformationMessage(`${relative} ${verdict}. Rule: ${rule.pattern} (${rule.source}:${rule.line})`, 'Open rule');
    if (choice !== 'Open rule') return;
    const source = rule.source.startsWith('~/') ? path.join(require('os').homedir(), rule.source.slice(2)) : path.resolve(root, rule.source);
    const position = new vscode.Position(Math.max(0, rule.line - 1), 0);
    await window.showTextDocument(vscode.Uri.file(source), { selection: new vscode.Range(position, position) });
  }

  suggestions(folder) {
    return suggest(fs.readdirSync(folder), patterns.rulesOf(read(path.join(folder, '.gitignore')) || ''));
  }

  async offerTemplates() {
    for (const f of folders()) {
      const folder = f.uri.fsPath;
      if (!settings(f.uri).get('suggestTemplates') || !fs.existsSync(path.join(folder, '.git'))) continue;
      if (this.recall('templates', folder).length || !this.suggestions(folder).length) continue;
      await this.remember('templates', folder, ['offered']);
      const choice = await window.showInformationMessage(`ignoreit has ignore suggestions for ${f.name}.`, 'Review');
      if (choice === 'Review') await this.setup(folder);
    }
  }

  async setup(chosen) {
    const folder = await this.pickFolder(chosen);
    if (!folder) return;
    const items = this.suggestions(folder).map(s => ({ label: s.rule, description: s.source, picked: true }));
    if (!items.length) return window.showInformationMessage('No ignore suggestions for this project.');
    const picked = await window.showQuickPick(items, { canPickMany: true, placeHolder: 'Choose what to ignore' });
    if (!picked || !picked.length) return;
    const file = path.join(folder, '.gitignore');
    const added = addRules(file, picked.map(p => p.label));
    if (added.length) this.announce(file, folder, added);
    this.schedule();
  }

  async clean(chosen) {
    const folder = await this.pickFolder(chosen);
    if (!folder) return;
    const file = path.join(folder, '.gitignore');
    const before = read(file);
    if (before === null) return window.showInformationMessage('This project has no .gitignore.');
    const result = patterns.cleanup(before);
    if (!result.removed.length) return window.showInformationMessage('.gitignore is already clean.');
    const preview = vscode.Uri.from({ scheme: 'ignoreit', path: '/.gitignore', query: String(Date.now()) });
    this.previews.set(preview.toString(), result.content);
    try {
      await commands.executeCommand('vscode.diff', vscode.Uri.file(file), preview, '.gitignore cleanup preview');
      const choice = await window.showInformationMessage(`Remove ${result.removed.length} redundant rule(s)?`, 'Apply');
      if (choice !== 'Apply') return;
      const open = workspace.textDocuments.find(d => d.uri.fsPath === file);
      if (read(file) !== before || (open && open.isDirty)) throw new Error('.gitignore changed during the preview. Run cleanup again.');
      fs.writeFileSync(file, result.content);
    } finally {
      this.previews.delete(preview.toString());
    }
  }

  guardOptions(folder) {
    return { allow: patterns.normalize(settings(vscode.Uri.file(folder)).get('secretAllow')), dismissed: this.secrets.dismissed() };
  }

  async syncGuards() {
    for (const folder of this.results.keys()) {
      await guard.writeConfig(folder, this.guardOptions(folder)).catch(error => window.showErrorMessage(`ignoreit: ${error.message}`));
    }
  }

  async setGuard(on, chosen) {
    const folder = await this.pickFolder(chosen);
    if (!folder) return;
    if (on) await guard.install(folder, this.guardOptions(folder));
    else await guard.uninstall(folder);
    this.refreshView();
    window.showInformationMessage(on ? 'Commit guard is on: commits with secrets will be blocked.' : 'Commit guard is off.');
  }

  async dismissSecret(uri, hash) {
    await this.secrets.dismiss(hash);
    await this.syncGuards();
    this.recheck();
  }

  recheck() {
    this.secrets.diagnostics.clear();
    this.refreshView();
    workspace.textDocuments.forEach(d => this.secrets.queue(d));
  }

  async scanSecrets() {
    const count = await window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'ignoreit: looking for secrets', cancellable: true },
      (_, token) => this.secrets.scanWorkspace(folders(), token));
    const choice = await window.showInformationMessage(count ? `Found ${count} possible secret(s).` : 'No secrets found.', ...(count ? ['Show'] : []));
    if (choice === 'Show') await commands.executeCommand('workbench.actions.view.problems');
  }

  async reset() {
    for (const key of ['undone', 'acceptedTracked', 'templates', 'dismissedSecrets']) await this.state.update(key, undefined);
    this.warned.clear();
    await this.syncGuards();
    this.recheck();
    return this.scanAll(true);
  }

  dispose() {
    clearTimeout(this.timer);
    [this.secrets, this.envDiagnostics, this.status, this.view].forEach(d => d.dispose());
  }
}

module.exports = { Ignoreit };
