const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const git = require('../git');
const { addRules, dropRules, read } = require('../scan');
const { revokePage } = require('../revoke');
const { inHead } = require('../staged');
const move = require('../move');
const env = require('../env');
const launch = require('../launch');
const guide = require('../guide');
const { scanText } = require('../secrets');
const { copySecret } = require('../clipboard');

const { window, workspace } = vscode;

/** Moving a key to .env, and the guides for files where that is not possible. Part of Ignoreit, in ../index.js. */
class MovePart {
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
          await copySecret(document.getText(range));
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
}

module.exports = { MovePart };
