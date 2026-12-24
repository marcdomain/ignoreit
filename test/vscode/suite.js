const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const { fakeKey } = require('./fixture');
const { contributes } = require('../../package.json');

const until = async (what, check, seconds = 20) => {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 200));
  }
};

const tests = {
  'every command in package.json works': async () => {
    const known = new Set(await vscode.commands.getCommands(true));
    assert.deepStrictEqual(contributes.commands.map(c => c.command).filter(c => !known.has(c)), []);
  },
  '.env is added to .gitignore': ({ read }) => until('.gitignore', () => (read('.gitignore') || '').split(/\r?\n/).includes('.env')),
  'a commit guard from an older version gets the newest checks': ({ read }) => {
    const newest = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'secrets.js'), 'utf8');
    return until('the guard update', () => read('.git/ignoreit/secrets.js') === newest && read('.git/ignoreit/shared.js'));
  },
  'a key is underlined, copied and cleared from the clipboard': async ({ uri }) => {
    const document = await vscode.workspace.openTextDocument(uri('src/mail.js'));
    const editor = await vscode.window.showTextDocument(document);
    const [found] = await until('the warning', () => {
      const list = vscode.languages.getDiagnostics(document.uri).filter(d => d.source === 'ignoreit');
      return list.length && list;
    });
    assert.match(found.message, /SendGrid API key/);
    assert.ok(!found.message.includes(fakeKey));
    editor.selection = new vscode.Selection(found.range.start, found.range.start);
    await vscode.commands.executeCommand('ignoreit.copyValue');
    assert.strictEqual(await vscode.env.clipboard.readText(), fakeKey);
    await until('the clipboard to clear', async () => await vscode.env.clipboard.readText() === '');
  },
  '"Not a secret" goes to a project\'s .ignoreit.json, as a hash': async ({ uri, read, write }) => {
    write('.ignoreit.json', '{}');
    const file = uri('src/mail.js');
    const hash = require('crypto').createHash('sha256').update(fakeKey).digest('hex');
    await vscode.commands.executeCommand('ignoreit.dismissSecret', file, hash);
    assert.deepStrictEqual(JSON.parse(read('.ignoreit.json')), { notSecrets: [hash] });
    await until('the warning to go', () => !vscode.languages.getDiagnostics(file).some(d => d.source === 'ignoreit'));
  },
  '.env opens with its values hidden': async ({ uri }) => {
    await vscode.commands.executeCommand('vscode.open', uri('.env'));
    // Its text would be an open text editor. The protected view is not one.
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.ok(!vscode.window.visibleTextEditors.some(e => path.basename(e.document.uri.fsPath) === '.env'));
  }
};

exports.run = async () => {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const at = name => path.join(root, ...name.split('/'));
  const project = {
    uri: name => vscode.Uri.file(at(name)),
    read: name => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : null),
    write: (name, text) => fs.writeFileSync(at(name), text)
  };
  await vscode.extensions.getExtension('marcdomain.ignoreit').activate();
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    try {
      await run(project);
      console.log(`ok - ${name}`);
    } catch (error) {
      failed++;
      console.error(`not ok - ${name}\n${error.stack}`);
    }
  }
  if (failed) throw new Error(`${failed} of ${Object.keys(tests).length} tests failed inside VS Code`);
  console.log(`all ${Object.keys(tests).length} tests passed inside VS Code`);
};
