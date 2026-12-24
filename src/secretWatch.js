const vscode = require('vscode');
const { feature, hiding } = require('./features');
const path = require('path');
const git = require('./git');
const { normalize, compile } = require('./patterns');
const { scanText } = require('./secrets');
const { revokePage } = require('./revoke');
const { envName, replacement } = require('./move');
const { kindOf, envEntry } = require('./launch');

const MAX_SIZE = 1024 * 1024;
const settings = uri => vscode.workspace.getConfiguration('ignoreit', uri);
/** Scan options for a file: random-looking strings are flagged only when that check is on. */
const optionsFor = uri => ({ loose: feature(settings(uri), 'findRandomStrings'), file: uri.path });
const where = uri => vscode.workspace.asRelativePath(uri, false);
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
    /** Hashes of the keys last seen in each file, to tell a newly added key from one already there. */
    this.known = new Map();
    this.alerted = new Set();
    this.bulk = new Set();
    this.team = [];
  }

  scan(text, uri) {
    return scanText(text, this.dismissed(), optionsFor(uri));
  }

  /** Hashes of values marked "Not a secret", on this computer and by the team (.ignoreit.json). */
  dismissed() {
    return [...new Set([...this.state.get('dismissedSecrets', []), ...this.team])];
  }

  async dismiss(hash) {
    await this.state.update('dismissedSecrets', [...new Set([...this.state.get('dismissedSecrets', []), hash])]);
  }

  allowed(uri) {
    const file = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
    return normalize(settings(uri).get('secretAllow')).some(p => compile(p)(file));
  }

  /** `bulk` is true when the change inserted a lot of text at once, like a paste or an AI agent's edit. */
  queue(document, bulk = false) {
    const key = document.uri.toString();
    if (bulk) this.bulk.add(key);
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
    const bulk = this.bulk.delete(uri.toString());
    this.track(uri, findings, bulk ? null : 'quiet');
    return this.show(uri, findings);
  }

  /** Many files at once is a checkout, an install or a build, not an agent at work, so those are skipped. */
  queueDisk(uri) {
    if (!feature(settings(uri), 'alertNewSecrets')) return;
    const key = `disk:${uri.toString()}`;
    if (!this.timers.has(key) && [...this.timers.keys()].filter(k => k.startsWith('disk:')).length >= 50) return;
    clearTimeout(this.timers.get(key));
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      this.checkDisk(uri).catch(() => {});
    }, 500));
  }

  /**
   * Checks a file changed on disk while it is not open, such as by an AI agent working in a terminal.
   * Keys that were not in the file before, or not in its last commit when ignoreit has not seen it, are new.
   */
  async checkDisk(uri) {
    if (uri.scheme !== 'file' || vscode.workspace.textDocuments.some(d => d.uri.toString() === uri.toString())) return;
    let text;
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.type !== vscode.FileType.File || stat.size > MAX_SIZE) return;
      text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
    } catch (_) {
      return; // deleted again
    }
    const findings = await this.find(uri, () => text, feature(settings(uri), 'scanSecrets'));
    if (!this.known.has(uri.toString())) {
      let before = '';
      try {
        before = await git.git(path.dirname(uri.fsPath), ['show', `HEAD:./${path.basename(uri.fsPath)}`]);
      } catch (_) { /* a new file */ }
      this.known.set(uri.toString(), new Set(scanText(before, [], optionsFor(uri)).map(f => f.hash)));
    }
    this.track(uri, findings, null);
    if (findings.length || (this.diagnostics.get(uri) || []).length) this.show(uri, findings);
  }

  /** Remembers the keys in a file, and reports ones that were just added unless `quiet`. */
  track(uri, findings, quiet) {
    const key = uri.toString();
    const before = this.known.get(key);
    this.known.set(key, new Set(findings.map(f => f.hash)));
    if (quiet || !before || !feature(settings(uri), 'alertNewSecrets')) return;
    const fresh = findings.filter(f => f.hash && !before.has(f.hash) && !this.alerted.has(f.hash));
    if (!fresh.length) return;
    fresh.forEach(f => this.alerted.add(f.hash));
    this.alert(uri, fresh).catch(() => {});
  }

  async alert(uri, fresh) {
    const first = fresh[0];
    const what = fresh.length > 1 ? `${fresh.length} possible keys were` : `A possible ${first.rule} was`;
    const document = await vscode.workspace.openTextDocument(uri);
    const fix = fresh.length === 1 ? fixOf(document, first) : null;
    const buttons = [...(fix === 'move' || fix === 'launch' ? ['Move to .env'] : []), 'Show me', 'Not a secret'];
    const choice = await vscode.window.showWarningMessage(`${what} just added to ${where(uri)}. Keys in code end up in Git and AI chats.`, ...buttons);
    if (choice === 'Move to .env') await vscode.commands.executeCommand('ignoreit.moveToEnv', uri.toString(), first.line, first.start, first.end, first.rule);
    if (choice === 'Show me') {
      const editor = await vscode.window.showTextDocument(document);
      const at = new vscode.Position(first.line, first.start);
      editor.selection = new vscode.Selection(at, at);
      editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
    if (choice === 'Not a secret') for (const f of fresh) await vscode.commands.executeCommand('ignoreit.dismissSecret', uri, f.hash);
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
    return text.length > MAX_SIZE || text.includes('\0') ? [] : this.scan(text, uri);
  }

  show(uri, findings) {
    setTimeout(() => this.onChange && this.onChange());
    this.diagnostics.set(uri, findings.map(f => {
      const item = f.loose
        ? new vscode.Diagnostic(new vscode.Range(f.line, f.start, f.line, f.end),
          'Possible secret: a random-looking string with no known key format. If it is not a secret, choose Not a secret.', vscode.DiagnosticSeverity.Information)
        : new vscode.Diagnostic(new vscode.Range(f.line, f.start, f.line, f.end),
          f.encoded ? `Possible ${f.rule}, base64-encoded in a Kubernetes Secret. Anyone who can read this file can decode it.`
            : (MESSAGES[kind(uri)] || (rule => `Possible ${rule}. If it was ever pushed, replace it.`))(f.rule), vscode.DiagnosticSeverity.Warning);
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
          const findings = this.scan(text, uri);
          if (findings.length) total += this.show(uri, findings);
        } catch (_) { /* deleted or unreadable since it was listed */ }
      }
    }
    return total;
  }

  /** Buttons for the secret on this line, as [{command, label, args}]. */
  fixesFor(document, line) {
    const found = (this.diagnostics.get(document.uri) || []).some(d => d.range.start.line === line);
    if (!found) return [];
    // The whole file is scanned: a key in a Kubernetes Secret is only found knowing the file is one.
    for (const f of this.scan(document.getText(), document.uri).filter(x => x.line === line)) {
      const fix = fixOf(document, f);
      const args = [document.uri.toString(), line, f.start, f.end, f.rule];
      const buttons = [];
      if (fix === 'move' || fix === 'launch') buttons.push({ command: 'ignoreit.moveToEnv', label: 'Move to .env', args });
      if (fix === 'guide') buttons.push({ command: 'ignoreit.fixGuide', label: 'How to fix', args: [...args, f.hash] });
      if (f.loose) {
        if (this.aiReady && this.aiReady()) buttons.push({ command: 'ignoreit.askAi', label: 'Ask AI', args });
        buttons.push({ command: 'ignoreit.dismissSecret', label: 'Not a secret', args: [document.uri, f.hash] });
      }
      if (f.encoded) buttons.push({ command: 'ignoreit.allowSecrets', label: 'Allow here', args: [document.uri.toString()] });
      if (buttons.length) return buttons;
    }
    return [];
  }

  provideCodeActions(document, range, context) {
    // The key is hidden on screen, so the cursor anywhere on its line is enough.
    const near = context.diagnostics.length ? context.diagnostics
      : (this.diagnostics.get(document.uri) || []).filter(d => d.range.start.line === range.start.line);
    const diagnostics = near.filter(d => d.source === 'ignoreit' && d.message.startsWith('Possible '));
    if (!diagnostics.length) return [];
    const findings = this.scan(document.getText(), document.uri);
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
      if (finding && finding.loose && this.aiReady && this.aiReady()) {
        const ask = new vscode.CodeAction('ignoreit: ask AI if this is a secret (the value is not sent)', vscode.CodeActionKind.QuickFix);
        ask.diagnostics = [diagnostic];
        ask.command = { command: 'ignoreit.askAi', title: 'Ask AI', arguments: [document.uri.toString(), finding.line, finding.start, finding.end, finding.rule] };
        actions.push(ask);
      }
      if (finding && finding.hash) {
        const dismiss = new vscode.CodeAction('ignoreit: not a secret, dismiss', vscode.CodeActionKind.QuickFix);
        dismiss.diagnostics = [diagnostic];
        dismiss.command = { command: 'ignoreit.dismissSecret', title: 'Dismiss', arguments: [document.uri, finding.hash] };
        actions.push(dismiss);
      }
      if (this.isOptedIn && !this.isOptedIn(document.uri) && hiding(settings(document.uri))) {
        const hide = new vscode.CodeAction('ignoreit: always open this file with values hidden', vscode.CodeActionKind.QuickFix);
        hide.diagnostics = [diagnostic];
        hide.command = { command: 'ignoreit.protectFile', title: 'Always open with values hidden', arguments: [document.uri] };
        actions.push(hide);
      }
      const allow = new vscode.CodeAction('ignoreit: allow secrets in this file, stop warning (values stay hidden)', vscode.CodeActionKind.QuickFix);
      allow.diagnostics = [diagnostic];
      allow.command = { command: 'ignoreit.allowSecrets', title: 'Allow here', arguments: [document.uri.toString()] };
      actions.push(allow);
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
