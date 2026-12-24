const vscode = require('vscode');
const { feature, DEFAULTS } = require('../features');
const fs = require('fs');
const path = require('path');
const git = require('../git');
const { addRules, dropRules, read } = require('../scan');
const { plural } = require('../tree');
const shared = require('../shared');
const { settings, folders } = require('../common');

const { window, workspace } = vscode;
/** Settings that protect the project, as opposed to personal preferences like how long values stay shown. */
const SHARED = [
  ['array', 'Files to keep out of Git'],
  ['hideValuesIn', 'Files whose values are hidden on screen'],
  ['secretAllow', 'Files where secrets are expected'],
  ['aiIgnoreFiles', 'AI ignore files'],
  ['additionalFiles', 'Other ignore files'],
  ['additionalFeatures', 'Checks you changed']
];
/** Features that protect the project. The others, such as the status bar, are personal. */
const TEAM_FEATURES = ['scanSecrets', 'findRandomStrings', 'blockAiAgents', 'checkStaged', 'checkPackaging', 'scanHistory', 'checkEnv', 'updateEnvExample'];

/** Sharing with the team: "Not a secret" choices, allowed files and settings. Part of Ignoreit, in ../index.js. */
class TeamPart {
  /** Reads the team's "Not a secret" choices again when .ignoreit.json changed, such as after a pull. */
  loadShared() {
    const team = [].concat(...folders().map(f => shared.parse(read(path.join(f.uri.fsPath, shared.FILE)) || '')));
    if (team.join() === this.secrets.team.join()) return;
    this.secrets.team = team;
    this.recheck();
  }

  async dismissSecret(uri, hash) {
    if (!hash) return;
    await this.secrets.dismiss(hash);
    const folder = uri && workspace.getWorkspaceFolder(uri);
    const file = folder && path.join(folder.uri.fsPath, shared.FILE);
    // A project that has the file already shares these choices, so this one goes there too.
    const sharing = Boolean(file) && fs.existsSync(file);
    if (sharing) this.share(file, hash);
    await this.syncGuards();
    this.recheck();
    if (!file || sharing || this.recall('shareOffered', folder.uri.fsPath).length) return;
    // Asked once per project. Not awaited: the notification can stay open for a long time.
    await this.remember('shareOffered', folder.uri.fsPath, ['offered']);
    window.showInformationMessage('Marked as not a secret on this computer. Teammates and the CI check still flag it.', 'Share with team')
      .then(choice => choice === 'Share with team' && this.share(file, hash, true))
      .then(undefined, error => window.showErrorMessage(`ignoreit: ${error.message}`));
  }

  /** Adds a hash, never the value, to .ignoreit.json. */
  share(file, hash, tell) {
    const text = shared.add(read(file), [hash]);
    if (text === null) throw new Error(`${shared.FILE} isn't valid JSON, so ignoreit left it alone.`);
    fs.writeFileSync(file, text);
    this.loadShared();
    if (tell) window.showInformationMessage(`Saved in ${shared.FILE}, as a hash and never the value. Commit it to share it. Later choices in this project go there too.`);
  }

  /**
   * This file is meant to hold secrets, such as a Kubernetes Secret: stop warning about it. Values still show as dots.
   * Adds the file to secretAllow in the project's settings, which the commit guard also reads.
   */
  async allowSecrets(input) {
    const uri = typeof input === 'string' ? vscode.Uri.parse(input) : input;
    const folder = uri && workspace.getWorkspaceFolder(uri);
    if (!folder) return;
    const file = path.relative(folder.uri.fsPath, uri.fsPath).replace(/\\/g, '/');
    const config = settings(folder.uri);
    const before = config.inspect('secretAllow').workspaceFolderValue || [];
    if (!before.includes(file)) await config.update('secretAllow', [...before, file], vscode.ConfigurationTarget.WorkspaceFolder);
    await this.syncGuards();
    this.recheck();
    const choice = await window.showInformationMessage(`No more warnings for ${file}. Its values still show as dots.`, 'Undo');
    if (choice === 'Undo') {
      const now = settings(folder.uri).inspect('secretAllow').workspaceFolderValue || [];
      await settings(folder.uri).update('secretAllow', now.filter(p => p !== file), vscode.ConfigurationTarget.WorkspaceFolder);
      await this.syncGuards();
      this.recheck();
    }
  }

  /** Saves the settings that protect the project to .vscode/settings.json, so the whole team gets them. */
  async shareSettings(chosen) {
    const folder = await this.pickFolder(chosen);
    if (!folder) return;
    const workspaceFolder = folders().find(f => f.uri.fsPath === folder);
    const config = settings(vscode.Uri.file(folder));
    const items = SHARED.map(([key, label]) => {
      const info = config.inspect(key);
      if (key === 'additionalFeatures') {
        // Only checks changed from their default are shared, so settings.json stays short.
        const project = info.workspaceFolderValue || {};
        const changed = TEAM_FEATURES.filter(name => feature(config, name) !== DEFAULTS[name] && project[name] !== feature(config, name));
        if (!changed.length) return null;
        return {
          key, label, picked: true, detail: 'changed in your settings',
          value: { ...project, ...Object.fromEntries(changed.map(name => [name, feature(config, name)])) },
          description: changed.map(name => `${name} ${feature(config, name) ? 'on' : 'off'}`).join(', ')
        };
      }
      const value = config.get(key);
      const custom = info.globalValue !== undefined && info.workspaceFolderValue === undefined && info.workspaceValue === undefined;
      return {
        key, value, label,
        description: Array.isArray(value) ? (value.length ? value.join(', ') : 'empty') : String(value),
        detail: info.workspaceFolderValue !== undefined || info.workspaceValue !== undefined ? 'already in the project settings' : custom ? 'changed in your settings' : undefined,
        picked: key === 'array' || custom
      };
    }).filter(Boolean);
    const recommend = { label: '$(extensions) Recommend ignoreit', description: 'in .vscode/extensions.json, so teammates are asked to install it', picked: true, recommend: true };
    const picked = await window.showQuickPick([...items, recommend], {
      canPickMany: true,
      placeHolder: 'Choose what to save in .vscode/settings.json for everyone on this project'
    });
    if (!picked || !picked.length) return;
    for (const item of picked.filter(i => i.key)) {
      await config.update(item.key, item.value, workspaceFolder ? vscode.ConfigurationTarget.WorkspaceFolder : vscode.ConfigurationTarget.Workspace);
    }
    const recommended = picked.some(i => i.recommend) && this.recommend(folder);
    const saved = picked.filter(i => i.key).length;
    if (!saved && !recommended) return;
    const ignored = await git.checkIgnore(folder, ['.vscode/settings.json', '.vscode/extensions.json']).catch(() => new Map());
    const hidden = ['.vscode/settings.json', '.vscode/extensions.json'].filter(f => git.isIgnored(ignored.get(f)));
    const done = [saved && `${plural(saved, 'setting')} saved to .vscode/settings.json`, recommended && 'ignoreit recommended'].filter(Boolean).join(', ');
    if (hidden.length) {
      const choice = await window.showWarningMessage(`${done}, but Git ignores ${hidden.join(' and ')}, so teammates won't get ${hidden.length > 1 ? 'them' : 'it'}.`, 'Commit it anyway');
      if (choice === 'Commit it anyway') await this.unignore(folder, hidden);
      return;
    }
    const choice = await window.showInformationMessage(`${done}. Commit .vscode to share ${saved + (recommended ? 1 : 0) > 1 ? 'them' : 'it'} with your team.`, 'Open');
    if (choice === 'Open') await window.showTextDocument(vscode.Uri.file(path.join(folder, '.vscode', saved ? 'settings.json' : 'extensions.json')));
  }

  /** Adds ignoreit to .vscode/extensions.json. Returns false when the file has comments it would lose. */
  recommend(folder) {
    const file = path.join(folder, '.vscode', 'extensions.json');
    const id = 'marcdomain.ignoreit';
    const text = read(file);
    let data = { recommendations: [] };
    if (text !== null) {
      try {
        data = JSON.parse(text);
      } catch (_) {
        window.showWarningMessage(`.vscode/extensions.json has comments, so ignoreit left it alone. Add "${id}" to its recommendations.`);
        return false;
      }
    }
    const list = Array.isArray(data.recommendations) ? data.recommendations : [];
    if (list.some(x => String(x).toLowerCase() === id)) return true;
    data.recommendations = [...list, id];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
    return true;
  }

  /** Re-includes files Git ignores; a whole ignored folder cannot be re-included, so that is undone and explained. */
  async unignore(folder, files) {
    const gitignore = path.join(folder, '.gitignore');
    const added = addRules(gitignore, files.map(f => `!${f}`));
    const after = await git.checkIgnore(folder, files);
    if (files.some(f => git.isIgnored(after.get(f)))) {
      dropRules(gitignore, added);
      const rule = after.get(files.find(f => git.isIgnored(after.get(f))));
      return window.showWarningMessage(`Git ignores the whole .vscode folder (${rule.pattern} in ${rule.source}:${rule.line}). Change it to .vscode/* first, then share again.`);
    }
    window.showInformationMessage(`${added.join(', ')} added to .gitignore. Commit .vscode to share it.`);
  }
}

module.exports = { TeamPart };
