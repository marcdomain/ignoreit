const vscode = require('vscode');
const { Ignoreit } = require('./src');

const SKIP = /[\\/](?:\.git|node_modules)[\\/]/;

/**
 * @param {vscode.ExtensionContext} context
 */
const activate = context => {
  const app = new Ignoreit(context);
  const { workspace } = vscode;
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
  register('ignoreit.enableGuard', folder => app.setGuard(true, folder));
  register('ignoreit.disableGuard', folder => app.setGuard(false, folder));
  register('ignoreit.showStatus', () => app.showStatus());
  register('ignoreit.fixExposed', problem => app.fixExposed(problem));
  register('ignoreit.stopTrackingFile', node => app.fixExposed({ ...node, tracked: true }));
  register('ignoreit.openSettings', () => app.openSettings());
  register('ignoreit.reset', () => app.reset());

  const watcher = workspace.createFileSystemWatcher('**/*');
  const onFile = uri => {
    if (!SKIP.test(uri.fsPath)) app.schedule();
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
    }),
    workspace.onDidOpenTextDocument(document => app.secrets.queue(document)),
    workspace.onDidChangeTextDocument(event => app.secrets.queue(event.document)),
    vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, app.secrets),
    workspace.registerTextDocumentContentProvider('ignoreit', {
      provideTextDocumentContent: uri => app.previews.get(uri.toString()) || ''
    })
  );

  workspace.textDocuments.forEach(document => app.secrets.queue(document));
  app.scanAll(false)
    .then(() => app.offerTemplates())
    .catch(error => vscode.window.showErrorMessage(`ignoreit: ${error.message}`));
};

const deactivate = () => {};

module.exports = { activate, deactivate };
