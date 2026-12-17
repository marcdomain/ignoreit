const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const git = require('./git');
const patterns = require('./patterns');
const agents = require('./agents');
const { addRules, read } = require('./scan');
const { revokePage } = require('./revoke');
const { normalize } = require('./patterns');
const { DEFAULT_FILES } = require('./mask');
const text = require('./aiText');
const { aiError } = require('./ai');

const { window, workspace, commands } = vscode;
const MAX_FILES = 400;

/** Runs an AI request with a cancellable progress notification. */
const withAi = (title, run) => window.withProgress(
  { location: vscode.ProgressLocation.Notification, title: `ignoreit: ${title}`, cancellable: true },
  async (_, token) => {
    try {
      return await run(token);
    } catch (error) {
      if (token.isCancellationRequested) return null;
      throw new Error(aiError(error), { cause: error });
    }
  });

/** The AI features, and the ones about AI tools that need no model. */
class AiCommands {
  constructor(app, ai) {
    this.app = app;
    this.ai = ai;
  }

  /** Asks the AI model whether a random-looking string is a secret. Only its name and shape are sent. */
  async askAi(uriString, line, start, end, rule) {
    const uri = typeof uriString === 'string' ? vscode.Uri.parse(uriString) : uriString;
    const document = await workspace.openTextDocument(uri);
    const prompt = text.secretPrompt({
      line: document.lineAt(line).text, start, end, file: workspace.asRelativePath(uri, false), language: document.languageId
    });
    const reply = await withAi('asking AI (the value is not sent)', token => this.ai.ask(prompt, token));
    if (reply === null) return;
    const answer = text.parseJson(reply);
    if (!answer || typeof answer.secret !== 'boolean') throw new Error('The AI model gave an answer ignoreit could not read. Try again.');
    const reason = typeof answer.reason === 'string' ? ` ${text.redact(answer.reason)}` : '';
    const confidence = typeof answer.confidence === 'string' ? ` (${answer.confidence} confidence)` : '';
    const hash = (this.app.secrets.scan(document.lineAt(line).text, uri).find(f => f.start === start) || {}).hash;
    const dismiss = () => hash && commands.executeCommand('ignoreit.dismissSecret', uri, hash);
    if (answer.secret) {
      const choice = await window.showWarningMessage(`AI: likely a secret${confidence}.${reason}`, 'Move to .env', 'Not a secret');
      if (choice === 'Move to .env') await commands.executeCommand('ignoreit.moveToEnv', uri.toString(), line, start, end, rule);
      if (choice === 'Not a secret') await dismiss();
    } else {
      const choice = await window.showInformationMessage(`AI: probably not a secret${confidence}.${reason}`, 'Not a secret', 'Keep flagged');
      if (choice === 'Not a secret') await dismiss();
    }
  }

  /** Copies the selection, or the whole file, with every secret replaced by <hidden>. For pasting into a chat or an issue. */
  async copySafe(uri) {
    const editor = window.activeTextEditor;
    const target = uri instanceof vscode.Uri ? uri : editor && editor.document.uri;
    if (!target) throw new Error('Open a file first.');
    const document = await workspace.openTextDocument(target);
    const selection = editor && editor.document === document && !editor.selection.isEmpty ? editor.selection : null;
    const original = document.getText(selection || undefined);
    const files = normalize(vscode.workspace.getConfiguration('ignoreit', target).get('hideValuesIn', DEFAULT_FILES));
    const credential = files.some(p => patterns.compile(p)(target.path.replace(/^\/+/, '')));
    // The whole file is checked, so a selection that starts in the middle of a value is still caught.
    const safe = text.redact(document.getText(), credential ? '.env' : target.path, selection && selection.start, selection && selection.end);
    const hidden = (safe.match(/<hidden>/g) || []).length - (original.match(/<hidden>/g) || []).length;
    await vscode.env.clipboard.writeText(safe);
    window.setStatusBarMessage(`$(check) ignoreit: copied${hidden > 0 ? ` with ${hidden} value${hidden > 1 ? 's' : ''} hidden` : ', no secrets found'}`, 4000);
  }

  /** Adds a one-line comment above each variable in .env.example. Only the names are sent to the AI model. */
  async describeExample(input) {
    const file = await this.pickExample(input);
    if (!file) return;
    const document = await workspace.openTextDocument(vscode.Uri.file(file));
    const before = document.getText();
    const lines = before.split(/\r?\n/);
    const names = lines.map((line, i) => ({ m: /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line), i }))
      .filter(({ m, i }) => m && !(i && /^\s*#/.test(lines[i - 1]))).map(({ m }) => m[1]);
    if (!names.length) return window.showInformationMessage('Every variable in .env.example already has a comment.');
    const reply = await withAi('describing .env.example (names only)', token => this.ai.ask(text.examplePrompt(names, this.project(path.dirname(file))), token));
    if (reply === null) return;
    const comments = text.parseJson(reply);
    if (!comments || typeof comments !== 'object' || Array.isArray(comments)) throw new Error('The AI model gave an answer ignoreit could not read. Try again.');
    const after = text.addComments(before, comments);
    if (after === before) return window.showInformationMessage('The AI model had nothing to add.');
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), after);
    await workspace.applyEdit(edit);
    await document.save();
    await window.showTextDocument(document, { preview: false });
    const choice = await window.showInformationMessage(`Comments added to ${plural(after.split(/\r?\n/).length - lines.length, 'variable')} in .env.example. Check them before you commit.`, 'Undo');
    if (choice !== 'Undo') return;
    const back = new vscode.WorkspaceEdit();
    back.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), before);
    await workspace.applyEdit(back);
    await document.save();
  }

  /** `input` is a .env.example file, a project folder from the ignoreit panel, or nothing. */
  async pickExample(input) {
    const given = input instanceof vscode.Uri ? input.fsPath : typeof input === 'string' ? input : null;
    if (given && fs.existsSync(given) && fs.statSync(given).isFile()) return given;
    const inFolder = given && fs.existsSync(given) ? new vscode.RelativePattern(vscode.Uri.file(given), '**/.env.example') : '**/.env.example';
    const found = await workspace.findFiles(inFolder, '**/node_modules/**', 20);
    if (!found.length) throw new Error('No .env.example found. Turn on updateEnvExample, or add one from the .env variables in the ignoreit panel.');
    if (found.length === 1) return found[0].fsPath;
    const item = await window.showQuickPick(found.map(uri => ({ label: workspace.asRelativePath(uri), uri })), { placeHolder: 'Which .env.example?' });
    return item && item.uri.fsPath;
  }

  /** Dependency names from common manifests, so descriptions can name the right service. */
  project(folder) {
    const names = [];
    try {
      const pkg = JSON.parse(read(path.join(folder, 'package.json')) || '{}');
      names.push(...Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }));
    } catch (_) { /* not valid JSON */ }
    const requirements = read(path.join(folder, 'requirements.txt'));
    if (requirements) names.push(...requirements.split('\n').map(l => l.trim().split(/[=<>~[; ]/)[0]).filter(n => n && !n.startsWith('#')));
    return names.slice(0, 60).join(', ');
  }

  /** Asks the AI model which untracked files to ignore. Only file paths are sent. */
  async suggestIgnore(chosen) {
    const folder = await this.app.pickFolder(chosen);
    if (!folder) return;
    const files = await git.untracked(folder);
    if (!files.length) return window.showInformationMessage('Every file is either committed or ignored, so there is nothing to suggest.');
    const gitignore = path.join(folder, '.gitignore');
    const existing = patterns.rulesOf(read(gitignore) || '');
    const reply = await withAi('asking AI what to ignore (file names only)', token => this.ai.ask(text.ignorePrompt(collapse(files).slice(0, MAX_FILES), existing), token));
    if (reply === null) return;
    const suggestions = text.ignoreSuggestions(text.parseJson(reply), existing)
      .map(s => ({ ...s, matches: files.filter(patterns.compile(s.rule)).length }))
      .filter(s => s.matches);
    if (!suggestions.length) return window.showInformationMessage('The AI model found nothing more to ignore.');
    const picked = await window.showQuickPick(suggestions.map(s => ({
      label: s.rule, description: `${plural(s.matches, 'file')}`, detail: s.reason, picked: true
    })), { canPickMany: true, placeHolder: 'Suggested by AI: untick any you want to keep committing' });
    if (!picked || !picked.length) return;
    const added = addRules(gitignore, picked.map(p => p.label));
    if (added.length) this.app.announce(gitignore, folder, added);
    this.app.schedule();
  }

  /** A page with what to do after a key was committed, with the AI model's provider steps when there is one. */
  async leakSteps(input) {
    const finding = input && (input.finding || input);
    const rule = typeof input === 'string' ? input : finding && finding.rule;
    if (!rule) throw new Error('Select a secret first.');
    const page = revokePage(rule);
    const file = finding && finding.file ? finding.file : null;
    const lines = [
      `# A ${rule} was committed`,
      '',
      `${file ? `It is in \`${file}\`${finding.commit ? `, commit ${finding.commit.slice(0, 7)}` : ''}. ` : ''}Anyone with a copy of the repository can find it in old commits, even after you delete it.`,
      '',
      '## Do this now',
      '',
      `1. **Revoke it** ${page ? `at [${page.site}](${page.url})` : 'where it was issued'}, and create a new one. This is the only step that makes the old key useless.`,
      '2. **Put the new one in `.env`**, which Git ignores. Click **Move to .env** above a key in your code to do it in one step.',
      `3. **Check for use you don't recognize** in ${page ? `${page.site}'s` : 'the provider\'s'} logs or billing, from the time it was committed.`,
      '4. **Turn on the commit guard** in the ignoreit panel, so the next one is blocked before it is committed.',
      '',
      '## Should I rewrite Git history?',
      '',
      'Only after revoking. Rewriting removes the key from new clones, but anyone who already pulled keeps it, and everyone has to re-clone.',
      'If you do: [git filter-repo](https://github.com/newren/git-filter-repo) with `--replace-text`, then force-push every branch.',
      ''
    ];
    let ai = '';
    if (this.ai.ready) {
      try {
        const reply = await withAi(`asking AI for ${page ? page.site : 'provider'} steps (the key is not sent)`, token => this.ai.ask(text.leakPrompt({ rule, site: page && page.site, pushed: true }), token));
        if (reply) ai = `## Steps for ${page ? page.site : 'this provider'}, from your AI model\n\nCheck these against the provider's own docs.\n\n${text.redact(reply.trim())}\n`;
      } catch (error) {
        ai = `## Steps from your AI model\n\nNot available: ${aiError(error)}\n`;
      }
    }
    const uri = vscode.Uri.from({ scheme: 'ignoreit', path: `/What to do now - ${rule}.md` });
    this.app.previews.set(uri.toString(), [...lines, ai].join('\n'));
    await commands.executeCommand('markdown.showPreview', uri);
  }

  /** Picks AI tools to keep away from the files on the list, including tools ignoreit didn't detect. */
  async blockTools(chosen) {
    const folder = await this.app.pickFolder(chosen);
    if (!folder) return;
    const config = workspace.getConfiguration('ignoreit', vscode.Uri.file(folder));
    const listed = new Set(config.get('aiIgnoreFiles') || []);
    const detected = new Set((this.app.results.get(folder) || {}).tools || []);
    const items = agents.TOOLS.map(tool => {
      const on = listed.has(tool.file) || detected.has(tool.name);
      return {
        label: tool.name,
        description: `${tool.file}${detected.has(tool.name) ? ' · used in this project' : ''}`,
        picked: on,
        tool
      };
    });
    const picked = await window.showQuickPick(items, {
      canPickMany: true, placeHolder: 'AI tools to keep away from your secrets. Ticked tools get your list in the file shown.'
    });
    if (!picked) return;
    const want = new Set(picked.map(p => p.tool.file));
    // Detected tools are always protected while blockAiAgents is on, so only extra tools are saved.
    const next = [...new Set([...[...listed].filter(name => want.has(name) || !agents.toolOf(name)),
      ...picked.filter(p => !detected.has(p.tool.name)).map(p => p.tool.file)])];
    const workspaceFolder = workspace.getWorkspaceFolder(vscode.Uri.file(folder));
    await config.update('aiIgnoreFiles', next, workspaceFolder && (workspace.workspaceFolders || []).length > 1
      ? vscode.ConfigurationTarget.WorkspaceFolder : vscode.ConfigurationTarget.Workspace);
    const off = items.filter(i => i.picked && detected.has(i.tool.name) && !want.has(i.tool.file));
    if (off.length) {
      window.showInformationMessage(`${off.map(i => i.label).join(', ')} ${off.length > 1 ? 'are' : 'is'} used in this project, so ignoreit keeps protecting ${off.length > 1 ? 'them' : 'it'}. To stop, turn off blockAiAgents in settings.`, 'Open settings')
        .then(choice => choice && this.app.openSettings('ignoreit.additionalFeatures'));
    }
    await this.app.scanAll(false);
  }
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Paths with folders of many files shown once, such as "dist/ (120 files)", so big folders fit in one prompt. */
const collapse = files => {
  const counts = new Map();
  files.forEach(file => {
    const top = file.includes('/') ? `${file.split('/')[0]}/` : null;
    if (top) counts.set(top, (counts.get(top) || 0) + 1);
  });
  const big = new Set([...counts].filter(([, n]) => n > 20).map(([dir]) => dir));
  const out = [...big].map(dir => `${dir} (${counts.get(dir)} files)`);
  files.forEach(file => {
    if (!big.has(`${file.split('/')[0]}/`)) out.push(file);
  });
  return out;
};

module.exports = { AiCommands, collapse };
