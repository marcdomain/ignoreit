const vscode = require('vscode');
const { feature } = require('./features');
const path = require('path');
const git = require('./git');
const { normalize, compile } = require('./patterns');
const { scanText } = require('./secrets');
const { revokePage } = require('./revoke');
const { envName, replacement } = require('./move');
const { kindOf, envEntry } = require('./launch');

const MAX_SIZE = 1024 * 1024;
const settings = uri => vscode.workspace.getConfiguration('ignoreit', uri);
const kind = uri => kindOf(uri.path);
const MESSAGES = {
  workflow: rule => `Possible ${rule} hard-coded in a GitHub Actions workflow. Anyone who can read the repository can see it.`,
  launch: rule => `Possible ${rule} in launch.json, which is often committed. Move it to .env and load it with envFile.`,
  tasks: rule => `Possible ${rule} in tasks.json, which is often committed.`
};

/** How a finding can be fixed: 'move' (to .env in place), 'launch' (to .env with envFile), 'guide', or null. */
const fixOf = (document, finding) => {
  if (!finding || finding.rule === 'private key') return null;
  const k = kind(document.uri);
  if (k === 'workflow' || k === 'tasks') return 'guide';
  if (k === 'launch') return envEntry(document.getText(), document.offsetAt(new vscode.Position(finding.line, finding.start))) ? 'launch' : null;
  const text = document.lineAt(finding.line).text;
  return replacement(text, finding.start, finding.end, document.languageId, envName(text, finding.start, finding.rule)) ? 'move' : null;
};

/** Underlines possible secrets in files that git would commit. */
class SecretWatch {
  constructor(state) {
    this.state = state;
    this.diagnostics = vscode.languages.createDiagnosticCollection('ignoreit-secrets');
    this.timers = new Map();
  }

  dismissed() {
    return this.state.get('dismissedSecrets', []);
  }

  async dismiss(hash) {
    await this.state.update('dismissedSecrets', [...new Set([...this.dismissed(), hash])]);
  }

  allowed(uri) {
    const file = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
    return normalize(settings(uri).get('secretAllow')).some(p => compile(p)(file));
  }

  queue(document) {
    const key = document.uri.toString();
    clearTimeout(this.timers.get(key));
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      this.check(document).catch(() => {}); // a background check must not interrupt typing
    }, 500));
  }

  async check(document) {
    const { uri } = document;
    if (uri.scheme !== 'file' || document.isClosed) return 0;
    const version = document.version;
    const findings = await this.find(uri, () => document.getText(), feature(settings(uri), 'scanSecrets'));
    if (document.version !== version) return 0;
    return this.show(uri, findings);
  }

  async find(uri, getText, enabled) {
    if (!enabled || !vscode.workspace.getWorkspaceFolder(uri) || this.allowed(uri)) return [];
    const cwd = path.dirname(uri.fsPath);
    const name = path.basename(uri.fsPath);
    let rule;
    try {
      rule = (await git.checkIgnore(cwd, [name])).get(name);
    } catch (_) {
      return []; // not in a git repository
    }
    if (git.isIgnored(rule) && !(await git.isTracked(cwd, name))) return [];
    const text = getText();
    return text.length > MAX_SIZE || text.includes('\0') ? [] : scanText(text, this.dismissed());
  }

  show(uri, findings) {
    setTimeout(() => this.onChange && this.onChange());
    this.diagnostics.set(uri, findings.map(f => {
      const item = new vscode.Diagnostic(new vscode.Range(f.line, f.start, f.line, f.end),
        (MESSAGES[kind(uri)] || (rule => `Possible ${rule}. If it was ever pushed, replace it.`))(f.rule), vscode.DiagnosticSeverity.Warning);
      item.source = 'ignoreit';
      return item;
    }));
    // The buttons above a line offer the fix only once its key is found.
    if (this.onFound) this.onFound();
    return findings.length;
  }

  async scanWorkspace(folders, token) {
    let total = 0;
    this.diagnostics.clear();
    if (this.onChange) this.onChange();
    for (const folder of folders) {
      let files;
      try {
        files = [...await git.tracked(folder.uri.fsPath), ...await git.untracked(folder.uri.fsPath)];
      } catch (_) {
        continue;
      }
      for (const file of new Set(files)) {
        if (token.isCancellationRequested) return total;
        const uri = vscode.Uri.file(path.join(folder.uri.fsPath, file));
        if (this.allowed(uri)) continue;
        try {
          const stat = await vscode.workspace.fs.stat(uri);
          if (stat.type !== vscode.FileType.File || stat.size > MAX_SIZE) continue;
          const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
          if (text.includes('\0')) continue;
          // Tracked files are scanned even when ignored, because git still commits them.
          const findings = scanText(text, this.dismissed());
          if (findings.length) total += this.show(uri, findings);
        } catch (_) { /* deleted or unreadable since it was listed */ }
      }
    }
    return total;
  }

  /** The fix for the secret on this line, as {command, label, args}, or null. */
  fixFor(document, line) {
    const found = (this.diagnostics.get(document.uri) || []).some(d => d.range.start.line === line);
    if (!found) return null;
    for (const f of scanText(document.lineAt(line).text, this.dismissed()).map(x => ({ ...x, line }))) {
      const fix = fixOf(document, f);
      const args = [document.uri.toString(), line, f.start, f.end, f.rule];
      if (fix === 'move' || fix === 'launch') return { command: 'ignoreit.moveToEnv', label: '$(arrow-right) Move to .env', args };
      if (fix === 'guide') return { command: 'ignoreit.fixGuide', label: '$(lightbulb) How to fix this', args: [...args, f.hash] };
    }
    return null;
  }

  provideCodeActions(document, range, context) {
    // The key is hidden on screen, so the cursor anywhere on its line is enough.
    const near = context.diagnostics.length ? context.diagnostics
      : (this.diagnostics.get(document.uri) || []).filter(d => d.range.start.line === range.start.line);
    const diagnostics = near.filter(d => d.source === 'ignoreit' && d.message.startsWith('Possible '));
    if (!diagnostics.length) return [];
    const findings = scanText(document.getText(), this.dismissed());
    return [].concat(...diagnostics.map(diagnostic => {
      const { start } = diagnostic.range;
      const finding = findings.find(f => f.line === start.line && f.start === start.character);
      const actions = [];
      const fix = fixOf(document, finding);
      if (fix === 'move' || fix === 'launch') {
        const move = new vscode.CodeAction(fix === 'launch' ? 'ignoreit: move to .env and load it with envFile' : 'ignoreit: move this secret to .env', vscode.CodeActionKind.QuickFix);
        move.diagnostics = [diagnostic];
        move.isPreferred = true;
        move.command = { command: 'ignoreit.moveToEnv', title: 'Move to .env', arguments: [document.uri, finding.line, finding.start, finding.end, finding.rule] };
        actions.push(move);
      }
      if (fix === 'guide') {
        const guide = new vscode.CodeAction('ignoreit: how to fix this', vscode.CodeActionKind.QuickFix);
        guide.diagnostics = [diagnostic];
        guide.isPreferred = true;
        guide.command = { command: 'ignoreit.fixGuide', title: 'How to fix this', arguments: [document.uri.toString(), finding.line, finding.start, finding.end, finding.rule, finding.hash] };
        actions.push(guide);
      }
      const page = finding && revokePage(finding.rule);
      if (page) {
        const revoke = new vscode.CodeAction(`ignoreit: revoke this ${finding.rule} at ${page.site}`, vscode.CodeActionKind.QuickFix);
        revoke.diagnostics = [diagnostic];
        revoke.command = { command: 'ignoreit.revoke', title: 'Revoke', arguments: [finding.rule] };
        actions.push(revoke);
      }
      if (finding && finding.hash) {
        const dismiss = new vscode.CodeAction('ignoreit: not a secret, dismiss', vscode.CodeActionKind.QuickFix);
        dismiss.diagnostics = [diagnostic];
        dismiss.command = { command: 'ignoreit.dismissSecret', title: 'Dismiss', arguments: [document.uri, finding.hash] };
        actions.push(dismiss);
      }
      const ignore = new vscode.CodeAction('ignoreit: ignore this file', vscode.CodeActionKind.QuickFix);
      ignore.diagnostics = [diagnostic];
      ignore.command = { command: 'ignoreit.ignoreFile', title: 'Ignore', arguments: [document.uri] };
      return [...actions, ignore];
    }));
  }

  dispose() {
    this.timers.forEach(clearTimeout);
    this.diagnostics.dispose();
  }
}

module.exports = { SecretWatch };
