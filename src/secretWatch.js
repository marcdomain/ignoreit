const vscode = require('vscode');
const path = require('path');
const git = require('./git');
const { normalize, compile } = require('./patterns');
const { scanText } = require('./secrets');
const { revokePage } = require('./revoke');
const { envName, replacement } = require('./move');

const MAX_SIZE = 1024 * 1024;
const settings = uri => vscode.workspace.getConfiguration('ignoreit', uri);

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
    const findings = await this.find(uri, () => document.getText(), settings(uri).get('scanSecrets'));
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
        `Possible ${f.rule}. If it was ever pushed, replace it.`, vscode.DiagnosticSeverity.Warning);
      item.source = 'ignoreit';
      return item;
    }));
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

  /** Arguments for moving the secret on this line to .env, or null. */
  movable(document, line) {
    const text = document.lineAt(line).text;
    const found = (this.diagnostics.get(document.uri) || []).some(d => d.range.start.line === line);
    const finding = found && scanText(text, this.dismissed()).find(f => f.rule !== 'private key'
      && replacement(text, f.start, f.end, document.languageId, envName(text, f.start, f.rule)));
    return finding ? [document.uri.toString(), line, finding.start, finding.end, finding.rule] : null;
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
      const text = document.lineAt(start.line).text;
      if (finding && finding.rule !== 'private key'
        && replacement(text, finding.start, finding.end, document.languageId, envName(text, finding.start, finding.rule))) {
        const move = new vscode.CodeAction('ignoreit: move this secret to .env', vscode.CodeActionKind.QuickFix);
        move.diagnostics = [diagnostic];
        move.isPreferred = true;
        move.command = { command: 'ignoreit.moveToEnv', title: 'Move to .env', arguments: [document.uri, finding.line, finding.start, finding.end, finding.rule] };
        actions.push(move);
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
