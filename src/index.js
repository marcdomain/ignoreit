const vscode = require('vscode');
const { feature, hiding, DEFAULTS } = require('./features');
const fs = require('fs');
const path = require('path');
const git = require('./git');
const guard = require('./guard');
const patterns = require('./patterns');
const { scanFolder, addRules, dropRules, read } = require('./scan');
const { SecretWatch } = require('./secretWatch');
const { ProtectionTree, plural } = require('./tree');
const { suggest } = require('./templates');
const history = require('./history');
const { revokePage } = require('./revoke');
const { MaskView } = require('./maskView');
const { Badges } = require('./badges');
const { RuleLens } = require('./lens');
const { scanStaged, unstage, inHead } = require('./staged');
const move = require('./move');
const env = require('./env');
const launch = require('./launch');
const guide = require('./guide');
const { scanText } = require('./secrets');
const help = require('./help');
const { Ai } = require('./ai');
const { AiCommands } = require('./aiCommands');

const { window, workspace, commands } = vscode;
const settings = uri => workspace.getConfiguration('ignoreit', uri);
const folders = () => (workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file');
const LARGE_HISTORY = 20000;
/** Settings that protect the project, as opposed to personal preferences like how long values stay shown. */
const SHARED = [
  ['array', 'Files to keep out of Git'],
  ['hideValuesIn', 'Files whose values are hidden on screen'],
  ['secretAllow', 'Files where secrets are expected'],
  ['aiIgnoreFiles', 'AI ignore files'],
  ['additionalFiles', 'Other ignore files'],
  ['additionalFeatures', 'Checks you changed']
];
/** Features that protect the project. The others, such as the status bar, are personal. */
const TEAM_FEATURES = ['scanSecrets', 'findRandomStrings', 'blockAiAgents', 'checkStaged', 'checkPackaging', 'scanHistory', 'checkEnv', 'updateEnvExample'];
const summary = files => files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '');

class Ignoreit {
  constructor(context) {
    this.state = context.workspaceState;
    this.secrets = new SecretWatch(this.state);
    this.envDiagnostics = vscode.languages.createDiagnosticCollection('ignoreit-env');
    this.status = window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.status.command = 'ignoreit.showStatus';
    // Next to the shield: turns hiding secrets on screen on or off, for when you share your screen.
    this.hiding = window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
    this.hiding.command = 'ignoreit.toggleHiding';
    this.results = new Map();
    this.running = new Map();
    this.warned = new Set();
    this.timer = null;
    this.lastError = '';
    this.previews = new Map();
    this.tree = new ProtectionTree(this);
    this.view = window.createTreeView('ignoreit.protection', { treeDataProvider: this.tree, showCollapseAll: false });
    this.secrets.diagnostics.onChange = () => this.refreshView();
    this.mask = new MaskView();
    this.mask.onChange = () => this.refreshView();
    this.mask.fixesFor = (document, line) => this.secrets.fixesFor(document, line);
    this.mask.dismissed = () => this.secrets.dismissed();
    this.secrets.onFound = () => this.mask.hintsChanged.fire();
    this.ai = new Ai();
    this.ai.onChange = () => { this.refreshView(); this.mask.hintsChanged.fire(); };
    this.secrets.aiReady = () => this.ai.ready;
    this.aiCommands = new AiCommands(this, this.ai);
    this.badges = new Badges(this);
    this.lens = new RuleLens();
    this.historyRuns = new Map();
    this.historySkipped = new Set();
    this.staged = new Map();
    this.stagedTimers = new Map();
    this.indexWatchers = new Map();
  }

  guardOn(folder) {
    return guard.isInstalled(folder);
  }

  /** Redraws the sidebar and its badge. */
  refreshView() {
    this.tree.refresh();
    this.badges.refresh();
    const issues = this.issues();
    this.view.badge = issues.length ? { value: issues.length, tooltip: issues.join('\n') } : undefined;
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
    this.lens.refresh();
    [...this.results.keys()]
      .filter(folder => feature(settings(vscode.Uri.file(folder)), 'scanHistory') && !this.historySkipped.has(folder))
      .forEach(folder => this.checkHistory(folder)
        .then(result => result && this.warnHistory(folder, result.added))
        .catch(() => {})); // background history checks stay quiet; the command reports errors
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
      updateEnvExample: feature(config, 'updateEnvExample'),
      checkPackaging: feature(config, 'checkPackaging'),
      additionalFiles: config.get('additionalFiles'),
      aiFiles: config.get('aiIgnoreFiles'),
      blockAgents: feature(config, 'blockAiAgents'),
      tools: { extensions: vscode.extensions.all.map(e => e.id), appName: vscode.env.appName },
      suppressed: this.recall('undone', key),
      suppressedExtra: this.recall('undoneExtra', key)
    });
    if (!result) return this.results.delete(key);
    const accepted = new Set(this.recall('acceptedTracked', key));
    result.tracked = result.tracked.filter(file => !accepted.has(file));
    const keep = new Set(this.recall('acceptedShipped', key));
    result.shipped = result.shipped.map(t => ({ ...t, patterns: t.patterns.filter(p => !keep.has(`${t.name}:${p}`)) })).filter(t => t.patterns.length);
    this.results.set(key, result);
    this.watchStaged(key);
    this.queueStaged(key);
    this.warnShipped(key, result.shipped);

    if (result.added.length) this.announce(path.join(key, '.gitignore'), key, result.added);
    if (result.extras.length) this.announceExtras(key, result.extras);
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

  /** One notification for rules added to other ignore files, such as .cursorignore. */
  async announceExtras(folder, extras) {
    try {
      const names = [...new Set(extras.map(e => e.name))];
      const rules = [...new Set(extras.map(e => e.pattern))];
      const choice = await window.showInformationMessage(`${rules.join(', ')} added to ${names.join(', ')}`, 'Undo');
      if (choice !== 'Undo') return;
      await this.remember('undoneExtra', folder, extras.map(e => `${e.name}:${e.pattern}`));
      names.forEach(name => dropRules(path.join(folder, name), extras.filter(e => e.name === name).map(e => e.rule)));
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

  /** Hiding is off by default. The button shows whether it is on, and a click flips it. */
  renderHiding() {
    if (!feature(settings(), 'statusBar') || !(workspace.workspaceFolders || []).length) {
      vscode.commands.executeCommand('setContext', 'ignoreit.hiding', hiding(settings()));
      return this.hiding.hide();
    }
    const on = hiding(settings());
    const share = on && !feature(settings(), 'hideValues') && this.sharing && this.sharing.share;
    vscode.commands.executeCommand('setContext', 'ignoreit.hiding', on);
    this.hiding.text = !on ? '$(eye) Secrets shown' : share ? '$(eye-closed) Secrets hidden (sharing)' : '$(eye-closed) Secrets hidden';
    this.hiding.tooltip = !on ? 'ignoreit: secret values show normally. Click to hide them as dots, for example before you share your screen.'
      : share ? `ignoreit: you're sharing your screen${share.by ? ` (${share.by})` : ''}, so secret values show as dots until the share ends. Click to show them anyway.`
        : 'ignoreit: secret values show as dots. Click to show them normally.';
    this.hiding.color = on ? new vscode.ThemeColor('charts.green') : undefined;
    this.hiding.show();
  }

  /** While a screen share hides values, showing them needs a yes. Then they stay shown until a new share starts. */
  async allowDuringShare() {
    if (!this.sharing || !this.sharing.hides() || !feature(settings(), 'followScreenSharing')) return true;
    const ok = await window.showWarningMessage("You're sharing your screen. Show values anyway?", { modal: true }, 'Show values');
    if (ok !== 'Show values') return false;
    this.sharing.allow();
    this.mask.refresh();
    this.render();
    return true;
  }

  /**
   * The status bar button. During a share it changes only this share, never your setting.
   * Returns whether values are hidden now, or null if you changed your mind.
   */
  async clickHiding() {
    const during = this.sharing && this.sharing.share && feature(settings(), 'followScreenSharing');
    if (!during) return this.toggleHiding(!feature(settings(), 'hideValues'));
    if (this.sharing.hides()) {
      if (!await this.allowDuringShare()) return null;
    } else {
      this.sharing.hideAgain();
      if (this.mask.shown) this.mask.set(false);
    }
    this.mask.refresh();
    this.render();
    return hiding(settings());
  }

  /** Saves the choice where it is decided: in the project's settings if the project sets it, otherwise in your User settings. */
  async toggleHiding(to) {
    const config = settings();
    const on = typeof to === 'boolean' ? to : !feature(config, 'hideValues');
    if (on === feature(config, 'hideValues')) return on;
    const group = config.inspect('additionalFeatures') || {};
    const old = config.inspect('hideValues') || {};
    const project = ['workspaceFolderValue', 'workspaceValue'].some(scope =>
      typeof (group[scope] || {}).hideValues === 'boolean' || typeof old[scope] === 'boolean');
    const scope = project ? 'workspaceValue' : 'globalValue';
    const current = group[scope] && typeof group[scope] === 'object' ? group[scope] : {};
    await config.update('additionalFeatures', { ...current, hideValues: on },
      project ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
    if (on && this.mask.shown) this.mask.set(false);
    window.setStatusBarMessage(on ? '$(eye-closed) ignoreit: secrets hidden' : '$(eye) ignoreit: secrets shown', 2500);
    return on;
  }

  render() {
    this.refreshView();
    this.renderHiding();
    if (!this.results.size) {
      this.envDiagnostics.clear();
      return this.status.hide();
    }
    const exposed = this.problems().length;
    const issues = this.issues();
    const count = issues.length;
    if (!feature(settings(), 'statusBar')) this.status.hide();
    this.status.text = !count ? '$(shield)' : count === exposed ? `$(shield) ${count} exposed` : `$(shield) ${plural(count, 'issue')}`;
    this.status.tooltip = count ? `ignoreit:\n${issues.join('\n')}` : 'ignoreit: every file on your list is ignored';
    this.status.color = count ? undefined : new vscode.ThemeColor('charts.green');
    this.status.backgroundColor = count ? new vscode.ThemeColor('statusBarItem.errorBackground') : undefined;
    if (feature(settings(), 'statusBar')) this.status.show();

    this.envDiagnostics.clear();
    this.results.forEach((result, folder) => {
      if (!feature(settings(vscode.Uri.file(folder)), 'checkEnv')) return;
      const notes = new Map();
      const note = (file, message) => {
        const item = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0), message, vscode.DiagnosticSeverity.Information);
        item.source = 'ignoreit';
        notes.set(file, [...(notes.get(file) || []), item]);
      };
      result.missing.forEach(({ file, keys }) => note(file, `Missing variables listed in .env.example: ${keys.join(', ')}`));
      (result.extra || []).forEach(({ file, keys }) => note(file, `Not listed in .env.example, so teammates won't know to set: ${keys.join(', ')}`));
      notes.forEach((items, file) => this.envDiagnostics.set(vscode.Uri.file(file), items));
    });
  }

  problems() {
    return [].concat(...[...this.results].map(([folder, r]) => [
      ...r.tracked.map(file => ({ folder, file, tracked: true })),
      ...r.exposed.map(file => ({ folder, file, tracked: false }))
    ]));
  }

  /** One line per thing to fix, for the status bar and panel badge. */
  issues() {
    const list = this.problems().map(p => `${p.file}: ${p.tracked ? 'tracked by Git' : 'not ignored'}`);
    this.staged.forEach(found => [...new Set(found.map(f => f.file))].forEach(file => list.push(`${file}: staged with a possible secret`)));
    this.results.forEach(r => (r.shipped || []).forEach(t => list.push(`${t.patterns.join(', ')}: packed into your ${t.tool}`)));
    return list;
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
    const staged = [].concat(...[...this.staged].map(([folder, found]) => [...new Set(found.map(f => f.file))].map(file => ({
      label: `$(git-commit) ${file}`,
      description: 'staged with a possible secret: select to unstage',
      run: () => this.unstage({ folder, files: [file] })
    }))));
    const shipped = [].concat(...[...this.results].map(([folder, r]) => (r.shipped || []).map(target => ({
      label: `$(package) ${target.patterns.join(', ')}`,
      description: `packed into your ${target.tool}: select to add to ${target.name}`,
      run: () => this.fixShipped({ folder, target })
    }))));
    const action = (icon, label, description, run) => ({ label: `$(${icon}) ${label}`, description, run });
    const items = [
      separator(files.length ? `${plural(files.length, 'file')} exposed` : 'Every file on your list is protected'),
      ...files,
      ...(staged.length ? [separator('Staged with secrets'), ...staged] : []),
      ...(shipped.length ? [separator('Packed into builds'), ...shipped] : []),
      separator('Actions'),
      action('lightbulb', 'Suggest ignore rules', 'for this type of project', () => this.setup()),
      action('sparkle', 'Clean up .gitignore', 'remove repeated rules, after a preview', () => this.clean()),
      action('search', 'Scan all files for secrets', 'everything Git would commit', () => this.scanSecrets()),
      action('history', 'Scan Git history for secrets', 'every commit on every branch', () => this.scanHistory()),
      action('shield', 'Keep AI tools away from secrets', 'Claude Code, Cursor and others', () => this.aiCommands.blockTools()),
      ...(this.ai.ready ? [
        action('sparkle', 'Suggest ignore rules with AI', 'only file names are sent', () => this.aiCommands.suggestIgnore()),
        action('sparkle', 'Describe .env.example with AI', 'only variable names are sent', () => this.aiCommands.describeExample())
      ] : []),
      action('rocket', 'Get started', 'a short tour of what ignoreit does', () => this.openWalkthrough()),
      action('organization', 'Share settings with your team', 'save them in .vscode/settings.json', () => this.shareSettings()),
      ...guards,
      this.mask.shown
        ? action('eye', 'Secret values: shown', 'select to hide them again', () => this.mask.set(false))
        : action('eye-closed', 'Secret values: hidden', 'select to show them until you hide them again', () => this.mask.set(true)),
      action('list-tree', 'Open the ignoreit panel', '', () => commands.executeCommand('ignoreit.protection.focus')),
      action('question', 'Help', 'get started, read the guide, report a problem', () => this.help()),
      action('settings-gear', 'Settings', 'your ignore list and options', () => this.openSettings())
    ];
    const item = await window.showQuickPick(items, { placeHolder: 'ignoreit: select a file to protect it, or an action', matchOnDescription: true });
    if (item && item.run) await item.run();
  }

  async fixExposed(problem) {
    if (problem.tracked) return this.stopTracking(problem.folder, [problem.file]);
    return this.ignore(vscode.Uri.file(path.join(problem.folder, problem.file)), 'file');
  }

  /** Opens ignoreit's settings, or one setting when given its id. */
  openSettings(setting) {
    const query = typeof setting === 'string' && setting.startsWith('ignoreit.') ? setting : '@ext:marcdomain.ignoreit';
    return commands.executeCommand('workbench.action.openSettings', query);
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
      if (!feature(settings(f.uri), 'suggestTemplates') || !fs.existsSync(path.join(folder, '.git'))) continue;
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
    if (!on) {
      await guard.uninstall(folder);
      this.refreshView();
      return window.showInformationMessage('Commit guard is off.');
    }
    const result = await guard.install(folder, this.guardOptions(folder));
    this.refreshView();
    window.showInformationMessage('Commit guard is on: commits with secrets will be blocked.'
      + (result.shared ? ` It was added to ${result.where}, which is committed with the project. It only runs for teammates who also turn the guard on.`
        : result.existing ? ` It runs before your existing pre-commit hook.` : ''));
  }

  async dismissSecret(uri, hash) {
    await this.secrets.dismiss(hash);
    await this.syncGuards();
    this.recheck();
  }

  /**
   * This file is meant to hold secrets, such as a Kubernetes Secret: stop warning about it. Values still show as dots.
   * Adds the file to secretAllow in the project's settings, which the commit guard also reads.
   */
  async allowSecrets(input) {
    const uri = typeof input === 'string' ? vscode.Uri.parse(input) : input;
    const folder = uri && workspace.getWorkspaceFolder(uri);
    if (!folder) return;
    const file = path.relative(folder.uri.fsPath, uri.fsPath).replace(/\\/g, '/');
    const config = settings(folder.uri);
    const before = config.inspect('secretAllow').workspaceFolderValue || [];
    if (!before.includes(file)) await config.update('secretAllow', [...before, file], vscode.ConfigurationTarget.WorkspaceFolder);
    await this.syncGuards();
    this.recheck();
    const choice = await window.showInformationMessage(`No more warnings for ${file}. Its values still show as dots.`, 'Undo');
    if (choice === 'Undo') {
      const now = settings(folder.uri).inspect('secretAllow').workspaceFolderValue || [];
      await settings(folder.uri).update('secretAllow', now.filter(p => p !== file), vscode.ConfigurationTarget.WorkspaceFolder);
      await this.syncGuards();
      this.recheck();
    }
  }

  recheck() {
    this.secrets.diagnostics.clear();
    this.mask.refresh();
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

  /** Secrets found in past commits, minus dismissed ones. */
  historyOf(folder) {
    const dismissed = new Set(this.secrets.dismissed());
    const saved = this.state.get('history', {})[folder];
    return ((saved && saved.findings) || []).filter(f => !f.hash || !dismissed.has(f.hash));
  }

  historyChecked(folder) {
    return Boolean(this.state.get('history', {})[folder]);
  }

  /** History scans of one project never overlap. Only new commits are read, unless `full`. */
  checkHistory(folder, full = false, token) {
    const run = (this.historyRuns.get(folder) || Promise.resolve()).catch(() => {}).then(() => this.historyNow(folder, full, token));
    this.historyRuns.set(folder, run);
    return run;
  }

  async historyNow(folder, full, token) {
    const saved = this.state.get('history', {})[folder] || { tips: [], findings: [] };
    const now = await history.tips(folder);
    if (!full && saved.tips.join() === now.join()) return null;
    if (!full && !saved.tips.length) {
      // A very long history is left for the command, so opening a big project stays fast.
      const commits = Number(await git.git(folder, ['rev-list', '--all', '--count'], { okCodes: [0, 128] })) || 0;
      if (commits > LARGE_HISTORY) {
        this.historySkipped.add(folder);
        this.refreshView();
        return null;
      }
    }
    const allowList = patterns.normalize(settings(vscode.Uri.file(folder)).get('secretAllow')).map(patterns.compile);
    const allow = file => allowList.some(test => test(file));
    let fresh;
    try {
      fresh = await history.scanHistory(folder, { since: full ? [] : saved.tips, allow, token });
    } catch (error) {
      if (full || !saved.tips.length) throw error;
      // An old tip may be gone after a branch was deleted, so read everything again.
      full = true;
      fresh = await history.scanHistory(folder, { allow, token });
    }
    if (fresh === null) return null; // cancelled
    this.historySkipped.delete(folder);
    const findings = history.merge(full ? [] : saved.findings, fresh);
    const known = new Set(saved.findings.map(history.key));
    await this.state.update('history', { ...this.state.get('history', {}), [folder]: { tips: now, findings } });
    this.refreshView();
    return { findings, added: findings.filter(f => !known.has(history.key(f))) };
  }

  async warnHistory(folder, added) {
    const dismissed = new Set(this.secrets.dismissed());
    const fresh = added.filter(f => !f.hash || !dismissed.has(f.hash));
    if (!fresh.length) return;
    const choice = await window.showWarningMessage(
      `${plural(fresh.length, 'possible secret')} found in the Git history of ${path.basename(folder)}. `
      + 'Old commits keep them even after a file is ignored or deleted, so revoke them.', 'Show');
    if (choice === 'Show') await commands.executeCommand('ignoreit.protection.focus');
  }

  async scanHistory() {
    const repos = [...this.results.keys()];
    if (!repos.length) throw new Error('No Git repository found.');
    const found = await window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'ignoreit: reading Git history', cancellable: true },
      async (_, token) => {
        let total = 0;
        for (const folder of repos) {
          if (token.isCancellationRequested) return null;
          const result = await this.checkHistory(folder, true, token);
          if (!result) return null;
          total += this.historyOf(folder).length;
        }
        return total;
      });
    if (found === null) return;
    const choice = await window.showInformationMessage(found
      ? `Found ${plural(found, 'possible secret')} in Git history. Revoke each one: ignoring a file does not remove it from old commits.`
      : 'No secrets found in Git history.', ...(found ? ['Show'] : []));
    if (choice === 'Show') await commands.executeCommand('ignoreit.protection.focus');
  }

  /** Opens the file as it was in the commit that added the secret. */
  async openHistory(node) {
    const { folder, finding: f } = node;
    const uri = vscode.Uri.from({
      scheme: 'ignoreit',
      path: `/${f.commit.slice(0, 7)}/${f.file}`,
      query: JSON.stringify({ root: folder, commit: f.commit, file: f.file })
    });
    const position = new vscode.Position(Math.max(0, f.line - 1), 0);
    await window.showTextDocument(uri, { selection: new vscode.Range(position, position), preview: true });
  }

  async revoke(input) {
    const rule = typeof input === 'string' ? input : input && (input.rule || (input.finding && input.finding.rule));
    const page = revokePage(rule);
    if (!page) return window.showInformationMessage('Replace this secret where it was issued, then remove it from the code.');
    await vscode.env.openExternal(vscode.Uri.parse(page.url));
  }

  watchStaged(folder) {
    if (this.indexWatchers.has(folder)) return;
    this.indexWatchers.set(folder, null);
    git.gitPath(folder, 'index').then(file => {
      const watcher = workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(path.dirname(file)), 'index'));
      const run = () => this.queueStaged(folder);
      watcher.onDidChange(run);
      watcher.onDidCreate(run);
      watcher.onDidDelete(run);
      this.indexWatchers.set(folder, watcher);
    }).catch(() => {});
  }

  queueStaged(folder) {
    clearTimeout(this.stagedTimers.get(folder));
    this.stagedTimers.set(folder, setTimeout(() => this.checkStaged(folder).catch(() => {}), 600));
  }

  async checkStaged(folder) {
    const uri = vscode.Uri.file(folder);
    let found = [];
    if (feature(settings(uri), 'checkStaged') && this.results.has(folder)) {
      const allowList = patterns.normalize(settings(uri).get('secretAllow')).map(patterns.compile);
      found = await scanStaged(folder, { dismissed: this.secrets.dismissed(), allow: file => allowList.some(t => t(file)) });
    }
    const changed = JSON.stringify(found) !== JSON.stringify(this.staged.get(folder) || []);
    if (found.length) this.staged.set(folder, found);
    else this.staged.delete(folder);
    if (changed) this.render();
    this.warnStaged(folder, found);
  }

  async warnStaged(folder, found) {
    const fresh = found.filter(f => !this.warned.has(`staged|${folder}|${f.file}|${f.line}|${f.hash}`));
    if (!fresh.length) return;
    fresh.forEach(f => this.warned.add(`staged|${folder}|${f.file}|${f.line}|${f.hash}`));
    const files = [...new Set(fresh.map(f => f.file))];
    const guardOff = !this.guardOn(folder);
    const choice = await window.showWarningMessage(
      `${summary(files)} ${files.length > 1 ? 'are' : 'is'} staged with a possible secret. Once committed, it stays in Git history.`,
      'Unstage', 'Show', ...(guardOff ? ['Block such commits'] : []));
    if (choice === 'Unstage') await this.unstage({ folder, files });
    if (choice === 'Show') await commands.executeCommand('ignoreit.protection.focus');
    if (choice === 'Block such commits') await this.setGuard(true, folder);
  }

  async unstage(input) {
    const folder = input.folder;
    const files = input.files || [input.file];
    await unstage(folder, files);
    window.showInformationMessage(`Unstaged ${summary(files)}. Your changes are still in the file.`);
    this.queueStaged(folder);
  }

  async warnShipped(folder, shipped) {
    for (const target of shipped) {
      const fresh = target.patterns.filter(p => !this.warned.has(`ship|${folder}|${target.name}|${p}`));
      if (!fresh.length) continue;
      fresh.forEach(p => this.warned.add(`ship|${folder}|${target.name}|${p}`));
      const choice = await window.showWarningMessage(
        `${fresh.join(', ')} would be packed into your ${target.tool}. Add ${fresh.length > 1 ? 'them' : 'it'} to ${target.name}?`,
        'Add', "Don't warn again");
      if (choice === 'Add') await this.fixShipped({ folder, target: { ...target, patterns: fresh } });
      if (choice === "Don't warn again") {
        await this.remember('acceptedShipped', folder, fresh.map(p => `${target.name}:${p}`));
        this.schedule();
      }
    }
  }

  async fixShipped({ folder, target }) {
    const file = path.join(folder, target.name);
    const rules = [].concat(...target.patterns.map(p => (target.rules && target.rules[p]) || [patterns.translate(path.basename(target.name), p)]));
    const added = addRules(file, rules);
    this.schedule();
    if (!added.length) return;
    const choice = await window.showInformationMessage(`${added.join(', ')} added to ${target.name}`, 'Undo');
    if (choice !== 'Undo') return;
    dropRules(file, added);
    await this.remember('acceptedShipped', folder, target.patterns.map(p => `${target.name}:${p}`));
    this.schedule();
  }

  /** Adds variable names, never values, to .env.example. */
  async addToExample({ file, keys }) {
    const example = `${file}.example`;
    const added = addRules(example, keys.map(k => `${k}=`));
    this.schedule();
    if (!added.length) return;
    const choice = await window.showInformationMessage(`${keys.join(', ')} added to .env.example`, 'Undo');
    if (choice !== 'Undo') return;
    dropRules(example, added);
    this.schedule();
  }

  /** Saves the settings that protect the project to .vscode/settings.json, so the whole team gets them. */
  async shareSettings(chosen) {
    const folder = await this.pickFolder(chosen);
    if (!folder) return;
    const workspaceFolder = folders().find(f => f.uri.fsPath === folder);
    const config = settings(vscode.Uri.file(folder));
    const items = SHARED.map(([key, label]) => {
      const info = config.inspect(key);
      if (key === 'additionalFeatures') {
        // Only checks changed from their default are shared, so settings.json stays short.
        const project = info.workspaceFolderValue || {};
        const changed = TEAM_FEATURES.filter(name => feature(config, name) !== DEFAULTS[name] && project[name] !== feature(config, name));
        if (!changed.length) return null;
        return {
          key, label, picked: true, detail: 'changed in your settings',
          value: { ...project, ...Object.fromEntries(changed.map(name => [name, feature(config, name)])) },
          description: changed.map(name => `${name} ${feature(config, name) ? 'on' : 'off'}`).join(', ')
        };
      }
      const value = config.get(key);
      const custom = info.globalValue !== undefined && info.workspaceFolderValue === undefined && info.workspaceValue === undefined;
      return {
        key, value, label,
        description: Array.isArray(value) ? (value.length ? value.join(', ') : 'empty') : String(value),
        detail: info.workspaceFolderValue !== undefined || info.workspaceValue !== undefined ? 'already in the project settings' : custom ? 'changed in your settings' : undefined,
        picked: key === 'array' || custom
      };
    }).filter(Boolean);
    const recommend = { label: '$(extensions) Recommend ignoreit', description: 'in .vscode/extensions.json, so teammates are asked to install it', picked: true, recommend: true };
    const picked = await window.showQuickPick([...items, recommend], {
      canPickMany: true,
      placeHolder: 'Choose what to save in .vscode/settings.json for everyone on this project'
    });
    if (!picked || !picked.length) return;
    for (const item of picked.filter(i => i.key)) {
      await config.update(item.key, item.value, workspaceFolder ? vscode.ConfigurationTarget.WorkspaceFolder : vscode.ConfigurationTarget.Workspace);
    }
    const recommended = picked.some(i => i.recommend) && this.recommend(folder);
    const saved = picked.filter(i => i.key).length;
    if (!saved && !recommended) return;
    const ignored = await git.checkIgnore(folder, ['.vscode/settings.json', '.vscode/extensions.json']).catch(() => new Map());
    const hidden = ['.vscode/settings.json', '.vscode/extensions.json'].filter(f => git.isIgnored(ignored.get(f)));
    const done = [saved && `${plural(saved, 'setting')} saved to .vscode/settings.json`, recommended && 'ignoreit recommended'].filter(Boolean).join(', ');
    if (hidden.length) {
      const choice = await window.showWarningMessage(`${done}, but Git ignores ${hidden.join(' and ')}, so teammates won't get ${hidden.length > 1 ? 'them' : 'it'}.`, 'Commit it anyway');
      if (choice === 'Commit it anyway') await this.unignore(folder, hidden);
      return;
    }
    const choice = await window.showInformationMessage(`${done}. Commit .vscode to share ${saved + (recommended ? 1 : 0) > 1 ? 'them' : 'it'} with your team.`, 'Open');
    if (choice === 'Open') await window.showTextDocument(vscode.Uri.file(path.join(folder, '.vscode', saved ? 'settings.json' : 'extensions.json')));
  }

  /** Adds ignoreit to .vscode/extensions.json. Returns false when the file has comments it would lose. */
  recommend(folder) {
    const file = path.join(folder, '.vscode', 'extensions.json');
    const id = 'marcdomain.ignoreit';
    const text = read(file);
    let data = { recommendations: [] };
    if (text !== null) {
      try {
        data = JSON.parse(text);
      } catch (_) {
        window.showWarningMessage(`.vscode/extensions.json has comments, so ignoreit left it alone. Add "${id}" to its recommendations.`);
        return false;
      }
    }
    const list = Array.isArray(data.recommendations) ? data.recommendations : [];
    if (list.some(x => String(x).toLowerCase() === id)) return true;
    data.recommendations = [...list, id];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
    return true;
  }

  /** Re-includes files Git ignores; a whole ignored folder cannot be re-included, so that is undone and explained. */
  async unignore(folder, files) {
    const gitignore = path.join(folder, '.gitignore');
    const added = addRules(gitignore, files.map(f => `!${f}`));
    const after = await git.checkIgnore(folder, files);
    if (files.some(f => git.isIgnored(after.get(f)))) {
      dropRules(gitignore, added);
      const rule = after.get(files.find(f => git.isIgnored(after.get(f))));
      return window.showWarningMessage(`Git ignores the whole .vscode folder (${rule.pattern} in ${rule.source}:${rule.line}). Change it to .vscode/* first, then share again.`);
    }
    window.showInformationMessage(`${added.join(', ')} added to .gitignore. Commit .vscode to share it.`);
  }

  /** The project root for a file: its Git repository, or its workspace folder. */
  async rootOf(uri) {
    const folder = workspace.getWorkspaceFolder(uri);
    const root = await git.locate(uri.fsPath).then(r => r.root, () => folder && folder.uri.fsPath);
    if (!root) throw new Error('Open the project folder first.');
    // Git gives the real path. Through a symlink (such as /tmp on macOS) the file's path differs,
    // so give the root the same form as the file's, or relative paths come out as ../../...
    try {
      const dir = path.dirname(uri.fsPath);
      const mapped = path.resolve(dir, path.relative(fs.realpathSync(dir), root));
      if (fs.realpathSync(mapped) === fs.realpathSync(root)) return mapped;
    } catch (_) { /* keep Git's path */ }
    return root;
  }

  /** Whether this secret is already in a commit, so revoking it matters. Never reads the value from Git into a message. */
  async committed(root, file, hash, rule) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    if (this.historyOf(root).some(f => f.file === relative && (hash ? f.hash === hash : f.rule === rule))) return true;
    return inHead(root, relative, hash, rule);
  }

  /** NAME=value in .env, the name in .env.example, and .env ignored. Returns an undo function. */
  async writeEnv(root, name, value, { replace = false } = {}) {
    const envFile = path.join(root, '.env');
    const line = move.envLine(name, value);
    const values = this.envValues(root);
    const differs = values.has(name) && values.get(name) !== value;
    if (differs && !replace) throw new Error(`${name} is already in .env with a different value. Use another name.`);
    const has = values.has(name) && !differs;
    if (!line && !has) throw new Error('This value has both kinds of quotes and a $ or \\, so .env cannot keep it exactly. Move it by hand.');
    let replaced = null;
    if (differs) {
      const before = read(envFile);
      replaced = env.replaceValue(before, name, line);
      fs.writeFileSync(envFile, replaced.text);
    }
    const addedEnv = has || differs ? [] : addRules(envFile, [line]);
    const example = `${envFile}.example`;
    const addedExample = fs.existsSync(example) && !new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`, 'm').test(read(example)) ? addRules(example, [`${name}=`]) : [];
    let ignoredNow = [];
    if (!git.isIgnored((await git.checkIgnore(root, ['.env']).catch(() => new Map())).get('.env'))) {
      ignoredNow = addRules(path.join(root, '.gitignore'), ['.env']);
    }
    return {
      ignoredNow: ignoredNow.length > 0,
      undo: () => {
        if (replaced) {
          const now = read(envFile) || '';
          const back = env.replaceValue(now, name, replaced.old.replace(/^\s*(?:export\s+)?/, ''));
          if (back && now.split(/\r?\n/)[replaced.at] !== undefined) fs.writeFileSync(envFile, back.text);
        }
        if (addedEnv.length) dropRules(envFile, addedEnv);
        if (addedExample.length) dropRules(example, addedExample);
        if (ignoredNow.length) dropRules(path.join(root, '.gitignore'), ignoredNow);
      }
    };
  }

  envValues(root) {
    return new Map((read(path.join(root, '.env')) || '').split(/\r?\n/)
      .map(l => /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*?)\s*$/.exec(l)).filter(Boolean)
      .map(m => [m[1], m[2].replace(/^(["'])(.*)\1$/, '$2')]));
  }

  /** After a move: Undo, and Revoke only when the old value is already in a commit. */
  async afterMove(message, rule, committed, undo) {
    const page = committed && revokePage(rule);
    const choice = await window.showInformationMessage(
      message + (committed ? ` It is already in a commit, so replace it${page ? ` at ${page.site}` : ' where it was issued'}.` : ''),
      'Undo', ...(page ? ['Revoke'] : []), ...(committed ? ['What do I do now?'] : []));
    if (choice === 'Revoke') await this.revoke(rule);
    if (choice === 'What do I do now?') await this.aiCommands.leakSteps(rule);
    if (choice === 'Undo') await undo();
    this.schedule();
  }

  /** A variable name chosen with a click, or typed when none of the suggestions fit. */
  /** `names` are [{name, base}]: name differs from base when base is in .env with another value. Values are never shown. */
  async pickName(names, taken, existing, value, envFile) {
    const note = ({ name, base }) => (base !== name ? `new name: ${base} is already in .env with a different value`
      : existing.get(name) === value ? 'already in .env with this value, it will be reused' : 'click to use this name');
    const items = [].concat(...names.map(n => [
      { label: `$(symbol-variable) ${n.name}`, description: note(n), name: n.name },
      ...(n.base !== n.name ? [{ label: `$(replace) Replace ${n.base} in .env`, description: 'overwrites the value there, Undo puts it back', name: n.base, replace: true }] : [])
    ]));
    if (names.some(n => n.base !== n.name)) items.push({ label: '$(go-to-file) Open .env', description: 'compare first, nothing is moved', open: true });
    items.push({ label: '$(edit) Another name…', description: 'type your own', custom: true });
    const picked = await window.showQuickPick(items, { title: 'ignoreit: move this secret to .env', placeHolder: 'Choose a name for the variable', ignoreFocusOut: true });
    if (!picked) return null;
    if (picked.open) {
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(envFile));
      return null;
    }
    if (picked.replace) {
      const ok = await window.showWarningMessage(`Replace the value of ${picked.name} in .env?`,
        { modal: true, detail: 'Code that already uses it gets the new value. Undo after the move puts the old one back.' }, 'Replace');
      return ok ? { name: picked.name, replace: true } : null;
    }
    if (!picked.custom) return { name: picked.name, replace: false };
    const typed = await window.showInputBox({
      title: 'ignoreit: move this secret to .env',
      ignoreFocusOut: true,
      prompt: 'Name of the variable',
      value: names[0].name,
      validateInput: v => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(v) ? 'Use letters, numbers and _'
        : taken(v) ? `${v} is already in .env with a different value. Pick another name, or choose Replace in the list` : null
    });
    return typed ? { name: typed, replace: false } : null;
  }

  /** Puts a hard-coded secret in .env and uses the variable in its place. */
  async moveToEnv(uri, line, start, end, rule) {
    if (typeof uri === 'string') uri = vscode.Uri.parse(uri);
    const document = await workspace.openTextDocument(uri);
    if (launch.kindOf(uri.path) === 'launch') return this.moveLaunchEnv(document, line, start, rule);
    const text = document.lineAt(line).text;
    const value = text.slice(start, end);
    if (move.inConstant(document.languageId, text, start, document.getText(new vscode.Range(0, 0, line, 0)))) {
      throw new Error('This key is in a constant, which is fixed when the code is built, so it can\'t read a variable from .env. Make it a normal variable first, then move it.');
    }
    const root = await this.rootOf(uri);
    const existing = this.envValues(root);
    const taken = name => existing.has(name) && existing.get(name) !== value;
    const free = base => {
      let name = base;
      for (let i = 2; taken(name); i++) name = `${base.replace(/_\d+$/, '')}_${i}`;
      return name;
    };
    const known = move.envName(text, start, null);
    const bases = [...new Set([move.envName(text, start, rule), known && !/^SECRET$/.test(known) ? known : null].filter(Boolean))];
    const names = bases.map(base => ({ base, name: free(base) })).filter((n, i, all) => all.findIndex(m => m.name === n.name) === i);
    const chosen = await this.pickName(names, taken, existing, value, path.join(root, '.env'));
    if (!chosen) return;
    const { name, replace } = chosen;
    const edit = move.replacement(text, start, end, document.languageId, name);
    if (!edit) throw new Error('This file type is not supported yet.');
    const hash = (scanText(text, [], { loose: true }).find(f => f.start === start) || {}).hash;
    const committed = await this.committed(root, uri.fsPath, hash, rule);
    const written = await this.writeEnv(root, name, value, { replace });

    const work = new vscode.WorkspaceEdit();
    work.replace(uri, new vscode.Range(line, edit.start, line, edit.end), edit.text);
    const imported = move.needsImport(document.languageId, document.getText());
    const importAt = imported ? move.importAt(document.languageId, document.getText()) : 0;
    const importText = imported ? move.importLine(document.languageId, document.getText()) : '';
    const importLines = importText.split('\n').length - 1;
    if (imported) work.insert(uri, new vscode.Position(importAt, 0), importText);
    const wasClean = !document.isDirty;
    if (!await workspace.applyEdit(work)) {
      written.undo();
      throw new Error('The file changed. Try again.');
    }
    if (wasClean) await document.save();
    this.schedule();

    await this.afterMove(`Moved to .env as ${name}${written.ignoredNow ? ', and .env is now ignored' : ''}. ${move.loadHint(document.languageId)}`,
      rule, committed, async () => {
        const shift = imported && importAt <= line ? importLines : 0;
        const back = new vscode.WorkspaceEdit();
        back.replace(uri, new vscode.Range(line + shift, edit.start, line + shift, edit.start + edit.text.length), text.slice(edit.start, edit.end));
        if (imported) back.delete(uri, new vscode.Range(importAt, 0, importAt + importLines, 0));
        await workspace.applyEdit(back);
        if (wasClean) await document.save();
        written.undo();
      });
  }

  /** Moves an env entry of a launch configuration to .env, and points the configuration at it with envFile. */
  async moveLaunchEnv(document, line, start, rule) {
    const { uri } = document;
    const before = document.getText();
    const entry = launch.envEntry(before, document.offsetAt(new vscode.Position(line, start)));
    if (!entry) throw new Error('Only values in a configuration\'s "env" can be moved.');
    const folder = workspace.getWorkspaceFolder(uri);
    const root = folder ? folder.uri.fsPath : await this.rootOf(uri);
    const target = entry.envFile ? entry.envFile.replace(/\$\{workspaceFolder\}/g, root) : path.join(root, '.env');
    if (/\$\{/.test(target)) throw new Error(`envFile is ${entry.envFile}, which ignoreit can't resolve. Move it by hand.`);
    const envRoot = path.dirname(path.resolve(root, target));
    if (path.basename(target) !== '.env') throw new Error(`envFile is ${entry.envFile}. Move it there by hand, or point envFile at .env.`);
    const existing = this.envValues(envRoot);
    let replace = false;
    if (existing.has(entry.name) && existing.get(entry.name) !== entry.value) {
      // The program reads this exact name, so the choice is which value wins.
      const pick = await window.showWarningMessage(`${entry.name} is already in .env with a different value. Nothing was moved yet.`,
        'Replace in .env', 'Open .env');
      if (pick === 'Open .env') await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(envRoot, '.env')));
      if (pick !== 'Replace in .env') return;
      replace = true;
    }
    const hash = (scanText(document.lineAt(line).text).find(f => f.start === start) || {}).hash;
    const committed = await this.committed(await this.rootOf(uri), uri.fsPath, hash, rule);
    const written = await this.writeEnv(envRoot, entry.name, entry.value, { replace });
    const after = launch.withoutEntry(before, entry, '${workspaceFolder}/.env');
    const work = new vscode.WorkspaceEdit();
    work.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(before.length)), after);
    const wasClean = !document.isDirty;
    if (!await workspace.applyEdit(work)) {
      written.undo();
      throw new Error('The file changed. Try again.');
    }
    if (wasClean) await document.save();
    this.schedule();
    await this.afterMove(`Moved ${entry.name} to .env${entry.envFile ? '' : ', and the configuration now loads it with envFile'}.`, rule, committed, async () => {
      if (document.getText() !== after) return window.showWarningMessage('launch.json changed since, so it was not undone.');
      const back = new vscode.WorkspaceEdit();
      back.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(after.length)), before);
      await workspace.applyEdit(back);
      if (wasClean) await document.save();
      written.undo();
    });
  }

  /** "How to fix this" for a secret in a workflow or tasks.json. The page never shows the value. */
  async fixGuide(uriString, line, start, end, rule, hash) {
    const uri = vscode.Uri.parse(uriString);
    const document = await workspace.openTextDocument(uri);
    const root = await this.rootOf(uri);
    const kind = launch.kindOf(uri.path);
    const text = document.lineAt(line).text;
    const name = launch.secretName(move.envName(text, start, rule));
    const remote = await git.git(root, ['remote', 'get-url', 'origin']).catch(() => '');
    const secretsUrl = guide.secretsPage(remote.trim());
    const committed = await this.committed(root, uri.fsPath, hash, rule);
    const page = revokePage(rule);
    const panel = window.createWebviewPanel('ignoreit.guide', 'Fix: hard-coded secret', vscode.ViewColumn.Beside, { enableScripts: true });
    const nonce = require('crypto').randomBytes(16).toString('hex');
    panel.webview.html = guide.guideHtml({
      kind, rule, name, file: path.relative(root, uri.fsPath).split(path.sep).join('/'), committed,
      revokeSite: page && page.site, secretsUrl, nonce, cspSource: panel.webview.cspSource
    });
    const current = () => {
      // The line may have moved since the page opened, so find the value again by its hash.
      const found = scanText(document.getText()).find(f => (hash ? f.hash === hash : f.line === line && f.start === start));
      return found && new vscode.Range(found.line, found.start, found.line, found.end);
    };
    panel.webview.onDidReceiveMessage(async ({ action, name: chosen }) => {
      try {
        const problem = ['replace', 'copyRef'].includes(action) && guide.checkName(chosen);
        if (problem) return window.showWarningMessage(problem);
        if (action === 'openSecrets') return vscode.env.openExternal(vscode.Uri.parse(secretsUrl));
        if (action === 'revoke') return this.revoke(rule);
        if (action === 'copyRef') {
          await vscode.env.clipboard.writeText(`\${{ secrets.${chosen} }}`);
          return window.setStatusBarMessage('$(check) ignoreit: copied', 2500);
        }
        const range = current();
        if (!range) return window.showInformationMessage('The value is no longer in the file.');
        if (action === 'copyValue') {
          await vscode.env.clipboard.writeText(document.getText(range));
          return window.setStatusBarMessage('$(check) ignoreit: value copied. Paste it as the secret value.', 4000);
        }
        if (action === 'replace') {
          const lineText = document.lineAt(range.start.line).text;
          const quoted = /["']$/.test(lineText.slice(0, range.start.character)) && lineText[range.end.character] === lineText[range.start.character - 1];
          const from = quoted ? range.with(range.start.translate(0, -1), range.end.translate(0, 1)) : range;
          const work = new vscode.WorkspaceEdit();
          work.replace(uri, from, `\${{ secrets.${chosen} }}`);
          const wasClean = !document.isDirty;
          await workspace.applyEdit(work);
          if (wasClean) await document.save();
          window.showInformationMessage(`The workflow now uses secrets.${chosen}. Make sure the secret is added on GitHub before the next run.`);
        }
      } catch (error) {
        window.showErrorMessage(`ignoreit: ${error.message}`);
      }
    });
  }

  /** Help: the walkthrough, the guide, and links to report a problem or suggest a feature. */
  async help() {
    const os = require('os');
    const info = { version: require('../package.json').version, vscode: vscode.version, os: `${os.type()} ${os.release()}` };
    const open = url => vscode.env.openExternal(vscode.Uri.parse(url));
    const items = [
      { label: '$(rocket) Get started', description: 'a short tour of what ignoreit does', run: () => this.openWalkthrough() },
      { label: '$(book) Read the guide', description: 'every feature and setting', run: () => open(`${help.REPO}#readme`) },
      { label: '$(bug) Report a problem', description: 'opens a GitHub issue with your versions filled in', run: () => open(help.issueUrl('problem', info)) },
      { label: '$(lightbulb) Suggest a feature', description: 'opens a GitHub issue for your idea', run: () => open(help.issueUrl('idea', info)) }
    ];
    const item = await window.showQuickPick(items, { placeHolder: 'ignoreit: how can we help?' });
    if (item) await item.run();
  }

  /** Opens the getting-started walkthrough. */
  openWalkthrough() {
    return commands.executeCommand('workbench.action.openWalkthrough', 'marcdomain.ignoreit#start', false);
  }

  /** Lists what a .gitignore rule matches; tracked files can stop being tracked. */
  async ruleFiles(root, files, kind) {
    if (kind === 'tracked') return this.stopTracking(root, files);
    const item = await window.showQuickPick(files.map(label => ({ label })), {
      placeHolder: kind === 'kept' ? 'Kept by this rule: select to open' : 'Ignored by this rule: select to open'
    });
    if (!item) return;
    const uri = vscode.Uri.file(path.join(root, item.label));
    return item.label.endsWith('/') ? commands.executeCommand('revealInExplorer', uri) : commands.executeCommand('vscode.open', uri);
  }

  async reset() {
    for (const key of ['undone', 'undoneExtra', 'acceptedTracked', 'acceptedShipped', 'templates', 'dismissedSecrets']) await this.state.update(key, undefined);
    this.warned.clear();
    await this.syncGuards();
    this.recheck();
    return this.scanAll(true);
  }

  dispose() {
    clearTimeout(this.timer);
    this.stagedTimers.forEach(clearTimeout);
    this.indexWatchers.forEach(w => w && w.dispose());
    [this.secrets, this.envDiagnostics, this.status, this.hiding, this.view, this.mask, this.badges, this.lens, this.ai].forEach(d => d.dispose());
  }
}

module.exports = { Ignoreit };
