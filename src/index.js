const vscode = require('vscode');
const { feature, hiding } = require('./features');
const fs = require('fs');
const path = require('path');
const git = require('./git');
const guard = require('./guard');
const patterns = require('./patterns');
const { scanFolder, addRules, dropRules, read } = require('./scan');
const { SecretWatch } = require('./secretWatch');
const { ProtectionTree, plural } = require('./tree');
const { suggest } = require('./templates');
const { MaskView } = require('./maskView');
const { Badges } = require('./badges');
const { RuleLens } = require('./lens');
const help = require('./help');
const { Ai } = require('./ai');
const { AiCommands } = require('./aiCommands');
const { settings, folders, summary } = require('./common');
const { HistoryPart } = require('./app/history');
const { BuildsPart } = require('./app/builds');
const { TeamPart } = require('./app/team');
const { MovePart } = require('./app/move');

const { window, workspace, commands } = vscode;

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
      this.loadShared();
      await Promise.all(folders().map(folder => this.scan(folder)));
      if (!this.guardsSynced && this.results.size) {
        // A guard turned on by an older version still runs that version's checks until it's updated.
        this.guardsSynced = true;
        await this.syncGuards(true);
      }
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
      : share ? `ignoreit: ${share.by ? `you're sharing your screen (${share.by})` : 'your screen is being shared or recorded'}, so secret values show as dots until it ends. Click to show them anyway.`
        : 'ignoreit: secret values show as dots. Click to show them normally.';
    this.hiding.color = on ? new vscode.ThemeColor('charts.green') : undefined;
    this.hiding.show();
  }

  /** While a screen share hides values, showing them needs a yes. Then they stay shown until a new share starts. */
  async allowDuringShare() {
    if (!this.sharing || !this.sharing.hides() || !feature(settings(), 'followScreenSharing')) return true;
    const ok = await window.showWarningMessage('Your screen is being shared or recorded. Show values anyway?', { modal: true }, 'Show values');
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

  /** `quiet` for the update when a project opens: a read-only .git folder is no reason for an error message. */
  async syncGuards(quiet = false) {
    for (const folder of this.results.keys()) {
      await guard.writeConfig(folder, this.guardOptions(folder)).catch(error => !quiet && window.showErrorMessage(`ignoreit: ${error.message}`));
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

  /** Help: the walkthrough, the guide, and links to report a problem or suggest a feature. */
  async help() {
    const os = require('os');
    const info = { version: require('../package.json').version, vscode: vscode.version, os: `${os.type()} ${os.release()}` };
    const open = url => vscode.env.openExternal(vscode.Uri.parse(url));
    const items = [
      { label: '$(rocket) Get started', description: 'a short tour of what ignoreit does', run: () => this.openWalkthrough() },
      { label: '$(book) Read the guide', description: 'every feature and setting', run: () => open(help.SITE) },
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

/** The larger areas live in src/app, one file each. Their methods work on the same object. */
[HistoryPart, BuildsPart, TeamPart, MovePart].forEach(part => {
  Object.getOwnPropertyNames(part.prototype).filter(name => name !== 'constructor').forEach(name => {
    if (name in Ignoreit.prototype) throw new Error(`Ignoreit.${name} is defined twice`);
    Ignoreit.prototype[name] = part.prototype[name];
  });
});

module.exports = { Ignoreit };
