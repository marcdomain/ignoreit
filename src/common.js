const { workspace } = require('vscode');

const settings = uri => workspace.getConfiguration('ignoreit', uri);
const folders = () => (workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file');
const summary = files => files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '');

module.exports = { settings, folders, summary };
