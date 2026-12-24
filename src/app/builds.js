const vscode = require('vscode');
const { feature } = require('../features');
const path = require('path');
const git = require('../git');
const patterns = require('../patterns');
const { addRules, dropRules } = require('../scan');
const { scanStaged, unstage } = require('../staged');
const { settings, summary } = require('../common');

const { window, workspace, commands } = vscode;

/** What is about to leave the project: staged files and files packed into builds. Part of Ignoreit, in ../index.js. */
class BuildsPart {
  watchStaged(folder) {
    if (this.indexWatchers.has(folder)) return;
    this.indexWatchers.set(folder, null);
    git.gitPath(folder, 'index').then(file => {
      const watcher = workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(path.dirname(file)), 'index'));
      const run = () => this.queueStaged(folder);
      watcher.onDidChange(run);
      watcher.onDidCreate(run);
      watcher.onDidDelete(run);
      this.indexWatchers.set(folder, watcher);
    }).catch(() => {});
  }

  queueStaged(folder) {
    clearTimeout(this.stagedTimers.get(folder));
    this.stagedTimers.set(folder, setTimeout(() => this.checkStaged(folder).catch(() => {}), 600));
  }

  async checkStaged(folder) {
    const uri = vscode.Uri.file(folder);
    let found = [];
    if (feature(settings(uri), 'checkStaged') && this.results.has(folder)) {
      const allowList = patterns.normalize(settings(uri).get('secretAllow')).map(patterns.compile);
      found = await scanStaged(folder, { dismissed: this.secrets.dismissed(), allow: file => allowList.some(t => t(file)) });
    }
    const changed = JSON.stringify(found) !== JSON.stringify(this.staged.get(folder) || []);
    if (found.length) this.staged.set(folder, found);
    else this.staged.delete(folder);
    if (changed) this.render();
    this.warnStaged(folder, found);
  }

  async warnStaged(folder, found) {
    const fresh = found.filter(f => !this.warned.has(`staged|${folder}|${f.file}|${f.line}|${f.hash}`));
    if (!fresh.length) return;
    fresh.forEach(f => this.warned.add(`staged|${folder}|${f.file}|${f.line}|${f.hash}`));
    const files = [...new Set(fresh.map(f => f.file))];
    const guardOff = !this.guardOn(folder);
    const choice = await window.showWarningMessage(
      `${summary(files)} ${files.length > 1 ? 'are' : 'is'} staged with a possible secret. Once committed, it stays in Git history.`,
      'Unstage', 'Show', ...(guardOff ? ['Block such commits'] : []));
    if (choice === 'Unstage') await this.unstage({ folder, files });
    if (choice === 'Show') await commands.executeCommand('ignoreit.protection.focus');
    if (choice === 'Block such commits') await this.setGuard(true, folder);
  }

  async unstage(input) {
    const folder = input.folder;
    const files = input.files || [input.file];
    await unstage(folder, files);
    window.showInformationMessage(`Unstaged ${summary(files)}. Your changes are still in the file.`);
    this.queueStaged(folder);
  }

  async warnShipped(folder, shipped) {
    for (const target of shipped) {
      const fresh = target.patterns.filter(p => !this.warned.has(`ship|${folder}|${target.name}|${p}`));
      if (!fresh.length) continue;
      fresh.forEach(p => this.warned.add(`ship|${folder}|${target.name}|${p}`));
      const choice = await window.showWarningMessage(
        `${fresh.join(', ')} would be packed into your ${target.tool}. Add ${fresh.length > 1 ? 'them' : 'it'} to ${target.name}?`,
        'Add', "Don't warn again");
      if (choice === 'Add') await this.fixShipped({ folder, target: { ...target, patterns: fresh } });
      if (choice === "Don't warn again") {
        await this.remember('acceptedShipped', folder, fresh.map(p => `${target.name}:${p}`));
        this.schedule();
      }
    }
  }

  async fixShipped({ folder, target }) {
    const file = path.join(folder, target.name);
    const rules = [].concat(...target.patterns.map(p => (target.rules && target.rules[p]) || [patterns.translate(path.basename(target.name), p)]));
    const added = addRules(file, rules);
    this.schedule();
    if (!added.length) return;
    const choice = await window.showInformationMessage(`${added.join(', ')} added to ${target.name}`, 'Undo');
    if (choice !== 'Undo') return;
    dropRules(file, added);
    await this.remember('acceptedShipped', folder, target.patterns.map(p => `${target.name}:${p}`));
    this.schedule();
  }
}

module.exports = { BuildsPart };
