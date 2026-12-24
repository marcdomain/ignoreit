const vscode = require('vscode');
const path = require('path');
const git = require('../git');
const patterns = require('../patterns');
const { plural } = require('../tree');
const history = require('../history');
const { revokePage } = require('../revoke');
const { RULES_VERSION } = require('../secrets');
const { settings } = require('../common');

const { window, commands } = vscode;
const LARGE_HISTORY = 20000;

/** Keys in past commits: scanning, warning, opening the commit and revoking. Part of Ignoreit, in ../index.js. */
class HistoryPart {
  /** Secrets found in past commits, minus dismissed ones. */
  historyOf(folder) {
    const dismissed = new Set(this.secrets.dismissed());
    const saved = this.state.get('history', {})[folder];
    return ((saved && saved.findings) || []).filter(f => !f.hash || !dismissed.has(f.hash));
  }

  historyChecked(folder) {
    return Boolean(this.state.get('history', {})[folder]);
  }

  /** History scans of one project never overlap. Only new commits are read, unless `full`. */
  checkHistory(folder, full = false, token) {
    const run = (this.historyRuns.get(folder) || Promise.resolve()).catch(() => {}).then(() => this.historyNow(folder, full, token));
    this.historyRuns.set(folder, run);
    return run;
  }

  async historyNow(folder, full, token) {
    const last = this.state.get('history', {})[folder];
    // Old commits read with older checks are read again once.
    const outdated = Boolean(last) && last.rules !== RULES_VERSION;
    let saved = !last ? { tips: [], findings: [] } : outdated ? { ...last, tips: [] } : last;
    let rules = RULES_VERSION;
    const now = await history.tips(folder);
    if (!full && !(outdated && now.length) && saved.tips.join() === now.join()) return null;
    if (!full && !saved.tips.length) {
      // A very long history is left for the command, so opening a big project stays fast.
      const commits = Number(await git.git(folder, ['rev-list', '--all', '--count'], { okCodes: [0, 128] })) || 0;
      if (commits > LARGE_HISTORY && outdated && last.tips.length) {
        // You had this one read with the command. New commits are still checked, and old ones wait for the command again.
        saved = last;
        rules = last.rules;
        if (saved.tips.join() === now.join()) return null;
      } else if (commits > LARGE_HISTORY) {
        this.historySkipped.add(folder);
        this.refreshView();
        return null;
      }
    }
    const allowList = patterns.normalize(settings(vscode.Uri.file(folder)).get('secretAllow')).map(patterns.compile);
    const allow = file => allowList.some(test => test(file));
    let fresh;
    try {
      fresh = await history.scanHistory(folder, { since: full ? [] : saved.tips, allow, token });
    } catch (error) {
      if (full || !saved.tips.length) throw error;
      // An old tip may be gone after a branch was deleted, so read everything again.
      full = true;
      rules = RULES_VERSION;
      fresh = await history.scanHistory(folder, { allow, token });
    }
    if (fresh === null) return null; // cancelled
    this.historySkipped.delete(folder);
    const findings = history.merge(full ? [] : saved.findings, fresh);
    const known = new Set(saved.findings.map(history.key));
    await this.state.update('history', { ...this.state.get('history', {}), [folder]: { tips: now, findings, rules } });
    this.refreshView();
    return { findings, added: findings.filter(f => !known.has(history.key(f))) };
  }

  async warnHistory(folder, added) {
    const dismissed = new Set(this.secrets.dismissed());
    const fresh = added.filter(f => !f.hash || !dismissed.has(f.hash));
    if (!fresh.length) return;
    const choice = await window.showWarningMessage(
      `${plural(fresh.length, 'possible secret')} found in the Git history of ${path.basename(folder)}. `
      + 'Old commits keep them even after a file is ignored or deleted, so revoke them.', 'Show');
    if (choice === 'Show') await commands.executeCommand('ignoreit.protection.focus');
  }

  async scanHistory() {
    const repos = [...this.results.keys()];
    if (!repos.length) throw new Error('No Git repository found.');
    const found = await window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'ignoreit: reading Git history', cancellable: true },
      async (_, token) => {
        let total = 0;
        for (const folder of repos) {
          if (token.isCancellationRequested) return null;
          const result = await this.checkHistory(folder, true, token);
          if (!result) return null;
          total += this.historyOf(folder).length;
        }
        return total;
      });
    if (found === null) return;
    const choice = await window.showInformationMessage(found
      ? `Found ${plural(found, 'possible secret')} in Git history. Revoke each one: ignoring a file does not remove it from old commits.`
      : 'No secrets found in Git history.', ...(found ? ['Show'] : []));
    if (choice === 'Show') await commands.executeCommand('ignoreit.protection.focus');
  }

  /** Opens the file as it was in the commit that added the secret. */
  async openHistory(node) {
    const { folder, finding: f } = node;
    const uri = vscode.Uri.from({
      scheme: 'ignoreit',
      path: `/${f.commit.slice(0, 7)}/${f.file}`,
      query: JSON.stringify({ root: folder, commit: f.commit, file: f.file })
    });
    const position = new vscode.Position(Math.max(0, f.line - 1), 0);
    await window.showTextDocument(uri, { selection: new vscode.Range(position, position), preview: true });
  }

  async revoke(input) {
    const rule = typeof input === 'string' ? input : input && (input.rule || (input.finding && input.finding.rule));
    const page = revokePage(rule);
    if (!page) return window.showInformationMessage('Replace this secret where it was issued, then remove it from the code.');
    await vscode.env.openExternal(vscode.Uri.parse(page.url));
  }
}

module.exports = { HistoryPart };
