const vscode = require('vscode');
const { Ignoreit } = require('./src');
const { git } = require('./src/git');
const { ProtectedView } = require('./src/protectView');
const { registerChat } = require('./src/chat');
const { Sharing } = require('./src/sharing');
const { feature, hiding, setSharing } = require('./src/features');

const SKIP = /[\\/](?:\.git|node_modules)[\\/]/;

/**
 * @param {vscode.ExtensionContext} context
 */
const activate = context => {
  const app = new Ignoreit(context);
  // Hide values in open editors before anything else, so they show as briefly as possible at startup.
  app.mask.refresh();
  // allow: during a screen share, showing a value needs a yes first.
  const protectedView = new ProtectedView({ dismissed: () => app.secrets.dismissed(), allow: () => app.allowDuringShare() });
  app.secrets.isOptedIn = uri => protectedView.isOptedIn(uri);
  const { workspace, window } = vscode;
  const register = (id, run) => context.subscriptions.push(vscode.commands.registerCommand(id, async (...args) => {
    try {
      return await run(...args);
    } catch (error) {
      vscode.window.showErrorMessage(`ignoreit: ${error.message}`);
    }
  }));

  register('extension.ignoreit', () => app.scanAll(true));
  register('ignoreit.ignoreFile', uri => app.ignore(uri, 'file'));
  register('ignoreit.ignoreType', uri => app.ignore(uri, 'type'));
  register('ignoreit.ignoreFolder', uri => app.ignore(uri, 'folder'));
  register('ignoreit.ignoreLocally', uri => app.ignore(uri, 'file', true));
  register('ignoreit.why', uri => app.why(uri));
  register('ignoreit.setup', folder => app.setup(folder));
  register('ignoreit.clean', folder => app.clean(folder));
  register('ignoreit.scanSecrets', () => app.scanSecrets());
  register('ignoreit.dismissSecret', (uri, hash) => app.dismissSecret(uri, hash));
  register('ignoreit.allowSecrets', uri => app.allowSecrets(uri || (window.activeTextEditor && window.activeTextEditor.document.uri)));
  register('ignoreit.enableGuard', folder => app.setGuard(true, folder));
  register('ignoreit.disableGuard', folder => app.setGuard(false, folder));
  register('ignoreit.showStatus', () => app.showStatus());
  register('ignoreit.fixExposed', problem => app.fixExposed(problem));
  register('ignoreit.stopTrackingFile', node => app.fixExposed({ ...node, tracked: true }));
  register('ignoreit.openSettings', setting => app.openSettings(setting));
  register('ignoreit.reset', () => app.reset());
  register('ignoreit.scanHistory', () => app.scanHistory());
  register('ignoreit.openHistory', node => app.openHistory(node));
  register('ignoreit.dismissHistory', node => app.dismissSecret(null, node.hash));
  register('ignoreit.revoke', input => app.revoke(input));
  register('ignoreit.showValues', async () => { if (await app.allowDuringShare()) app.mask.set(true); });
  register('ignoreit.hideValues', () => app.mask.set(false));
  register('ignoreit.moveToEnv', (uri, line, start, end, rule) => app.moveToEnv(uri, line, start, end, rule));
  register('ignoreit.unstage', node => app.unstage(node));
  register('ignoreit.fixShipped', node => app.fixShipped(node));
  register('ignoreit.peekValue', async (uri, line, start) => { if (await app.allowDuringShare()) app.mask.peek(uri, line, start); });
  register('ignoreit.hideValue', () => app.mask.unpeek());
  register('ignoreit.copyValue', (uri, line, start) => app.mask.copy(uri, line, start));
  register('ignoreit.addToExample', node => app.addToExample(node));
  register('ignoreit.shareSettings', folder => app.shareSettings(folder));
  register('ignoreit.fixGuide', (uri, line, start, end, rule, hash) => app.fixGuide(uri, line, start, end, rule, hash));
  register('ignoreit.openWalkthrough', () => app.openWalkthrough());
  register('ignoreit.help', () => app.help());
  register('ignoreit.ruleFiles', (root, files, kind) => app.ruleFiles(root, files, kind));
  // Open secret files follow: into the protected view when hiding turns on, back to the code editor when it turns off.
  const follow = async () => {
    if (hiding(workspace.getConfiguration('ignoreit'))) await protectedView.protectRestored();
    else await protectedView.openAllAsCode();
  };
  register('ignoreit.toggleHiding', async () => {
    if (await app.clickHiding() !== null) await follow();
  });

  // Values hide once when a share starts: an app capturing the screen (macOS), or a screen recorder writing ~/.ignoreit/sharing.json.
  const sharing = new Sharing({
    onChange: async share => {
      if (!feature(workspace.getConfiguration('ignoreit'), 'followScreenSharing')) return;
      if (share) {
        app.mask.set(false);
        protectedView.hideAll();
      }
      app.mask.refresh();
      app.render();
      await follow();
    }
  });
  app.sharing = sharing;
  setSharing(() => sharing.state());
  sharing.start();
  // In a remote window this runs on the remote machine, not on the one with your screen, so skip there.
  if (!vscode.env.remoteName) sharing.watchApps({ enabled: () => feature(workspace.getConfiguration('ignoreit'), 'followScreenSharing') });
  context.subscriptions.push(sharing);
  // A screen recorder can open vscode://marcdomain.ignoreit/secrets?hide=true when it starts and hide=false when it stops.
  if (window.registerUriHandler) {
    context.subscriptions.push(window.registerUriHandler({
      handleUri: uri => {
        const hide = new URLSearchParams(uri.query).get('hide');
        if (uri.path.replace(/\/+$/, '') !== '/secrets' || !['true', 'false'].includes(hide)) return;
        // Like the share file: it starts or ends a share in this window and never changes your settings.
        sharing.setLink(hide === 'true');
      }
    }));
  }
  register('ignoreit.protectFile', uri => protectedView.protectFile(uri));
  register('ignoreit.unprotectFile', uri => protectedView.unprotectFile(uri));
  register('ignoreit.askAi', (uri, line, start, end, rule) => app.aiCommands.askAi(uri, line, start, end, rule));
  register('ignoreit.copySafe', uri => app.aiCommands.copySafe(uri));
  register('ignoreit.describeExample', input => app.aiCommands.describeExample(input));
  register('ignoreit.suggestIgnoreAi', folder => app.aiCommands.suggestIgnore(folder));
  register('ignoreit.leakSteps', input => app.aiCommands.leakSteps(input));
  register('ignoreit.blockAiTools', folder => app.aiCommands.blockTools(folder));
  registerChat(context, app, app.ai, app.aiCommands);

  const watcher = workspace.createFileSystemWatcher('**/*');
  const onFile = uri => {
    if (SKIP.test(uri.fsPath)) return;
    app.schedule();
    // A file written outside the editor, such as by an AI agent in a terminal, may have a new key in it.
    app.secrets.queueDisk(uri);
  };
  context.subscriptions.push(
    app,
    watcher,
    watcher.onDidCreate(onFile),
    watcher.onDidChange(onFile),
    watcher.onDidDelete(onFile),
    workspace.onDidChangeWorkspaceFolders(() => app.schedule()),
    workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('ignoreit')) return;
      app.schedule();
      app.recheck();
      app.syncGuards();
      app.mask.refresh();
      app.lens.refresh();
      app.render();
    }),
    window.onDidChangeVisibleTextEditors(() => app.mask.refresh()),
    window.onDidChangeActiveTextEditor(() => app.mask.onEditor()),
    window.onDidChangeTextEditorSelection(event => app.mask.onSelection(event)),
    window.onDidChangeWindowState(state => { app.mask.onWindow(state); protectedView.onWindow(state); }),
    window.registerCustomEditorProvider('ignoreit.protected', protectedView, { supportsMultipleEditorsPerDocument: true }),
    vscode.languages.registerHoverProvider({ scheme: 'file' }, app.mask),
    workspace.onDidChangeConfiguration(event => event.affectsConfiguration('editor.codeLens') && app.mask.hintsChanged.fire()),
    workspace.onDidChangeConfiguration(event => event.affectsConfiguration('workbench.editorAssociations') && protectedView.context()),
    workspace.onDidChangeWorkspaceFolders(() => protectedView.context()),
    workspace.onDidChangeTextDocument(event => app.mask.queue(event.document)),
    window.registerFileDecorationProvider(app.badges),
    vscode.languages.registerCodeLensProvider({ scheme: 'file', pattern: '**/.gitignore' }, app.lens),
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, app.mask),
    workspace.onDidOpenTextDocument(document => app.secrets.queue(document)),
    // A lot of text at once is a paste or an AI agent's edit, which can bring a key with it.
    workspace.onDidChangeTextDocument(event => app.secrets.queue(event.document, event.contentChanges.some(c => c.text.length >= 16))),
    vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, app.secrets),
    workspace.registerTextDocumentContentProvider('ignoreit', {
      provideTextDocumentContent: uri => {
        if (app.previews.has(uri.toString())) return app.previews.get(uri.toString());
        // A file as it was in an old commit, opened from "Secrets in Git history".
        try {
          const { root, commit, file } = JSON.parse(uri.query);
          if (/^[0-9a-f]{7,64}$/.test(commit)) return git(root, ['show', `${commit}:${file}`]);
        } catch (_) { /* not a history link */ }
        return '';
      }
    })
  );

  protectedView.protectRestored().catch(() => {});
  app.ai.refresh().catch(() => {});
  workspace.textDocuments.forEach(document => app.secrets.queue(document));
  app.mask.refresh();
  app.scanAll(false)
    .then(() => app.offerTemplates())
    .catch(error => vscode.window.showErrorMessage(`ignoreit: ${error.message}`));
};

const deactivate = () => {};

module.exports = { activate, deactivate };
