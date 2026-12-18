const vscode = require('vscode');
const path = require('path');
const { feature, hiding } = require('./features');
const { hiddenRanges, isEnvFile, DEFAULT_FILES } = require('./mask');
const { normalize } = require('./patterns');
const { envLine } = require('./move');
const { rows, entryEnd, isProtected, associationKey, optedIn } = require('./protect');

const { window, workspace, commands } = vscode;
const settings = uri => workspace.getConfiguration('ignoreit', uri);

/**
 * Secret files open here instead of the text editor. VS Code shows a custom editor empty until the
 * extension is ready, so a value is never drawn, not even for a frame at startup. The page gets a
 * value only when you click Show, Copy or Edit on it.
 */
class ProtectedView {
  /** `dismissed` returns the hashes marked "not a secret", so those show as text here too. */
  constructor({ dismissed = () => [], allow = async () => true } = {}) {
    this.views = new Set();
    this.dismissed = dismissed;
    this.allow = allow;
    this.context();
  }

  /** Files you chose to open here, besides .env and credential files, as absolute paths. */
  optedInPaths() {
    return [].concat(...(workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file').map(folder => {
      const associations = workspace.getConfiguration('workbench', folder.uri).get('editorAssociations');
      return optedIn(associations).map(rel => path.join(folder.uri.fsPath, rel));
    }));
  }

  isOptedIn(uri) {
    return uri.scheme === 'file' && this.optedInPaths().includes(uri.fsPath);
  }

  /** Menus show "Always open with values hidden" or "Stop" depending on this list. */
  context() {
    const paths = this.optedInPaths();
    commands.executeCommand('setContext', 'ignoreit.optedInFiles', [...paths, ...paths.map(p => vscode.Uri.file(p).path)]);
  }

  /** Updates editorAssociations in the project's settings, where the choice belongs. */
  async associate(uri, on) {
    const folder = workspace.getWorkspaceFolder(uri);
    if (!folder) throw new Error('Open the folder that has this file first.');
    const key = associationKey(path.relative(folder.uri.fsPath, uri.fsPath));
    const config = workspace.getConfiguration('workbench', folder.uri);
    const multi = (workspace.workspaceFolders || []).length > 1;
    const info = config.inspect('editorAssociations') || {};
    const current = (multi ? info.workspaceFolderValue : info.workspaceValue) || {};
    const next = { ...(Array.isArray(current) ? {} : current) };
    if (on) next[key] = 'ignoreit.protected';
    else delete next[key];
    await config.update('editorAssociations', Object.keys(next).length ? next : undefined,
      multi ? vscode.ConfigurationTarget.WorkspaceFolder : vscode.ConfigurationTarget.Workspace);
    this.context();
  }

  /** Opts a file in: from now on it opens here, so its values are never drawn, even at startup. */
  async protectFile(input) {
    const uri = toUri(input);
    if (isProtected(uri.path)) return window.showInformationMessage(`${path.basename(uri.fsPath)} already opens with values hidden.`);
    await this.associate(uri, true);
    // Open tabs move to the view. When the file isn't open, it opens, so you see the result.
    if (!await this.reopen(uri, 'ignoreit.protected')) await commands.executeCommand('vscode.openWith', uri, 'ignoreit.protected', { preview: false });
    const choice = await window.showInformationMessage(`${path.basename(uri.fsPath)} now opens with values hidden. Click Open as code for the code with colours, values still as dots.`, 'Undo');
    if (choice === 'Undo') await this.unprotectFile(uri);
  }

  async unprotectFile(input) {
    const uri = toUri(input);
    await this.associate(uri, false);
    await this.reopen(uri, 'default');
  }

  /** Moves open tabs of a file to another editor. Returns true when the file had a tab open. */
  async reopen(uri, viewType) {
    if (!window.tabGroups) return false;
    let open = false;
    for (const group of window.tabGroups.all) {
      for (const tab of group.tabs) {
        const input = tab.input;
        const same = input && input.uri && input.uri.toString() === uri.toString();
        open = open || Boolean(same);
        const text = input instanceof vscode.TabInputText;
        const custom = vscode.TabInputCustom && input instanceof vscode.TabInputCustom;
        if (!same || tab.isDirty || (viewType === 'default' ? !custom : !text)) continue;
        await commands.executeCommand('vscode.openWith', uri, viewType, { viewColumn: group.viewColumn, preserveFocus: !tab.isActive, preview: false });
        await window.tabGroups.close(tab, true);
      }
    }
    return open;
  }

  async resolveCustomTextEditor(document, panel) {
    if (!hiding(settings(document.uri))) return this.openAsText(document, panel);
    const view = { document, panel };
    this.views.add(view);
    const nonce = [...Array(32)].map(() => Math.floor(Math.random() * 36).toString(36)).join('');
    panel.webview.options = { enableScripts: true };
    const chosen = !isProtected(document.uri.path);
    panel.webview.html = page(nonce, panel.webview.cspSource, path.basename(document.uri.fsPath), isEnvFile(document.uri.path), chosen);

    const ranges = () => hiddenRanges(document.getText(), document.uri.path, {
      files: normalize(settings(document.uri).get('hideValuesIn', DEFAULT_FILES)),
      loose: feature(settings(document.uri), 'findRandomStrings'),
      dismissed: this.dismissed()
    });
    const find = id => {
      const [line, start] = String(id).split(':').map(Number);
      return ranges().find(r => r.line === line && r.start === start) || null;
    };
    const valueOf = r => document.lineAt(r.line).text.slice(r.start, r.end);
    const post = message => panel.webview.postMessage(message);
    const send = () => post({ type: 'rows', rows: rows(document.getText(), ranges(), document.uri.path) });
    const later = () => {
      clearTimeout(view.timer);
      const seconds = Number(settings(document.uri).get('hideAgainAfter', 60));
      if (seconds > 0) view.timer = setTimeout(() => post({ type: 'hideAll' }), seconds * 1000);
    };
    const apply = async edit => {
      if (!await workspace.applyEdit(edit)) return post({ type: 'error', text: 'The file changed. Try again.' });
      await document.save();
    };

    const handlers = {
      ready: send,
      show: async ({ id }) => { const r = find(id); if (r && await this.allow()) { post({ type: 'value', id, value: valueOf(r) }); later(); } },
      showAll: async () => { if (!await this.allow()) return; ranges().forEach(r => post({ type: 'value', id: `${r.line}:${r.start}`, value: valueOf(r) })); post({ type: 'allShown' }); later(); },
      copy: async ({ id }) => {
        const r = find(id);
        if (!r) return;
        await vscode.env.clipboard.writeText(valueOf(r));
        window.setStatusBarMessage('$(check) ignoreit: value copied', 2500);
      },
      startEdit: async ({ id }) => { const r = find(id); if (r && await this.allow()) post({ type: 'editValue', id, value: valueOf(r) }); },
      edit: async ({ id, value }) => {
        const r = find(id);
        if (!r) return post({ type: 'error', text: 'That value moved. Try again.' });
        if (/[\r\n]/.test(value)) return post({ type: 'error', text: 'Use one line. For a value over several lines, click Open as code.' });
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, new vscode.Range(r.line, r.start, r.line, r.end), value);
        await apply(edit);
      },
      add: async ({ name, value }) => {
        name = String(name || '').trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return post({ type: 'error', text: 'Use letters, numbers and _ for the name, not starting with a number.' });
        if (rows(document.getText(), [], document.uri.path).some(row => row.name === name)) {
          return post({ type: 'error', text: `${name} is already in this file. Use Edit on it instead.` });
        }
        const line = envLine(name, String(value || ''));
        if (!line) return post({ type: 'error', text: 'This value has both kinds of quotes and a $ or \\, so it cannot be kept exactly. Click Open as code to add it.' });
        const text = document.getText();
        const eol = text.includes('\r\n') ? '\r\n' : '\n';
        const edit = new vscode.WorkspaceEdit();
        edit.insert(document.uri, document.positionAt(text.length), `${text && !/\n$/.test(text) ? eol : ''}${line}${eol}`);
        await apply(edit);
        post({ type: 'added' });
      },
      remove: async ({ line }) => {
        const lines = document.getText().split(/\r?\n/);
        const row = rows(lines[line] || '', [], document.uri.path)[0];
        if (!row || !row.name) return;
        const ok = await window.showWarningMessage(`Delete ${row.name} from ${path.basename(document.uri.fsPath)}?`, { modal: true }, 'Delete');
        if (ok !== 'Delete') return;
        const edit = new vscode.WorkspaceEdit();
        edit.delete(document.uri, new vscode.Range(line, 0, entryEnd(lines, line) + 1, 0));
        await apply(edit);
      },
      openText: () => this.openAsText(document, panel),
      stop: () => this.unprotectFile(document.uri)
    };

    const subscriptions = [
      panel.webview.onDidReceiveMessage(message => {
        const run = handlers[message && message.type];
        if (run) Promise.resolve(run(message)).catch(error => post({ type: 'error', text: error.message }));
      }),
      workspace.onDidChangeTextDocument(event => { if (event.document === document) send(); }),
      workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('ignoreit')) send(); })
    ];
    view.hideAll = () => { clearTimeout(view.timer); post({ type: 'hideAll' }); };
    panel.onDidDispose(() => {
      clearTimeout(view.timer);
      subscriptions.forEach(s => s.dispose());
      this.views.delete(view);
    });
  }

  async openAsText(document, panel) {
    await commands.executeCommand('vscode.openWith', document.uri, 'default', panel.viewColumn);
    panel.dispose();
  }

  /** VS Code restores, or opens from the command line, before it knows this view, so those tabs move here at startup. */
  async protectRestored() {
    if (!window.tabGroups || !hiding(settings())) return;
    for (const group of window.tabGroups.all) {
      for (const tab of group.tabs) {
        const uri = tab.input instanceof vscode.TabInputText && tab.input.uri;
        if (!uri || uri.scheme !== 'file' || !(isProtected(uri.path) || this.isOptedIn(uri)) || tab.isDirty) continue;
        await commands.executeCommand('vscode.openWith', uri, 'ignoreit.protected', { viewColumn: group.viewColumn, preserveFocus: !tab.isActive, preview: false });
        await window.tabGroups.close(tab, true);
      }
    }
  }

  /** Hiding was turned off: every protected view becomes the code editor. */
  async openAllAsCode() {
    for (const view of [...this.views]) await this.openAsText(view.document, view.panel);
  }

  onWindow(state) {
    if (state.focused) return;
    this.views.forEach(view => feature(settings(view.document.uri), 'hideOnBlur') && view.hideAll());
  }

  hideAll() {
    this.views.forEach(view => view.hideAll());
  }
}

const toUri = input => {
  const uri = input instanceof vscode.Uri ? input : typeof input === 'string' ? vscode.Uri.parse(input)
    : input && input.resourceUri ? input.resourceUri : window.activeTextEditor && window.activeTextEditor.document.uri;
  if (!uri || uri.scheme !== 'file') throw new Error('Open or select a file first.');
  return uri;
};

const page = (nonce, cspSource, title, env, chosen) => `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
[hidden]{display:none!important}
body{font-family:var(--vscode-font-family);color:var(--vscode-editor-foreground);background:var(--vscode-editor-background);margin:0;padding:0 0 40px}
header{position:sticky;top:0;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 16px;background:var(--vscode-editor-background);border-bottom:1px solid var(--vscode-panel-border,#8884);z-index:1}
header h1{font-size:1em;font-weight:600;margin:0 auto 0 0;display:flex;align-items:center;gap:8px}
header small{font-weight:normal;color:var(--vscode-descriptionForeground)}
button{font:inherit;font-size:.92em;padding:3px 10px;border-radius:4px;border:1px solid var(--vscode-button-border,transparent);cursor:pointer;background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
button:hover{filter:brightness(1.15)}
.rows{font-family:var(--vscode-editor-font-family);font-size:var(--vscode-editor-font-size);padding:8px 0}
.row{display:flex;align-items:baseline;min-height:1.6em;padding:1px 16px 1px 0;white-space:pre}
.row:hover{background:var(--vscode-editor-lineHighlightBackground,#8881)}
.num{width:4ch;text-align:right;padding-right:2ch;color:var(--vscode-editorLineNumber-foreground);flex:none;user-select:none}
.text{display:block;min-width:0;white-space:pre-wrap;word-break:break-all}
.comment{color:var(--vscode-descriptionForeground)}
.dots{color:var(--vscode-descriptionForeground);letter-spacing:1px}
.dots.secret{color:var(--vscode-editorWarning-foreground)}
.value{color:var(--vscode-editor-foreground);user-select:text}
.acts{display:inline-flex;gap:4px;margin-left:12px;white-space:nowrap;word-break:normal;vertical-align:baseline;font-family:var(--vscode-font-family);opacity:.75}
.row:hover .acts,.acts:focus-within{opacity:1}
.acts button{padding:0 7px;font-size:.85em}
input{font-family:var(--vscode-editor-font-family);font-size:var(--vscode-editor-font-size);background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border,#8886);border-radius:3px;padding:1px 5px;min-width:18ch}
.error{margin:8px 16px;padding:6px 10px;border-radius:4px;background:var(--vscode-inputValidation-errorBackground,#a003);border:1px solid var(--vscode-inputValidation-errorBorder,#a00)}
.add{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px 16px}
.hint{padding:4px 16px;color:var(--vscode-descriptionForeground);font-size:.9em}
</style></head><body>
<header><h1>${title.replace(/[&<>"]/g, '')} <small>values hidden</small></h1>
<button id="all">Show all</button>${env ? '<button id="addBtn">Add variable</button>' : ''}<button id="text" title="The code editor, with colours. Values stay hidden as dots">Open as code</button>${chosen ? '<button id="stop" title="Open this file in the code editor again from now on, with values as dots">Stop hiding on open</button>' : ''}</header>
<div id="error" class="error" hidden></div>
<div id="addForm" class="add" hidden><input id="addName" placeholder="NAME" spellcheck="false" aria-label="Name"><span>=</span>
<input id="addValue" type="password" placeholder="value" spellcheck="false" aria-label="Value"><button id="addShow" title="Show what you type">Show</button>
<button id="addSave" class="primary">Add</button><button id="addCancel">Cancel</button></div>
<div id="rows" class="rows" role="list"></div>
<div class="hint">Click Show, Copy or Edit next to a value. Shown values hide again when you leave VS Code or after a while.</div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const btn = (label, run, cls) => { const b = el('button', cls, label); b.addEventListener('click', run); return b; };
let data = [], shown = new Map(), editing = null, allShown = false;
const send = m => vscode.postMessage(m);
const error = text => { const e = $('error'); e.textContent = text || ''; e.hidden = !text; };

function chip(id, secret) {
  const wrap = el('span');
  if (editing && editing.id === id) {
    const input = el('input'); input.type = 'password'; input.value = editing.value; input.spellcheck = false; input.setAttribute('aria-label', 'New value');
    const save = () => { send({ type: 'edit', id, value: input.value }); editing = null; };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { editing = null; render(); } });
    const acts = el('span', 'acts');
    acts.append(btn('Show', e => { input.type = input.type === 'password' ? 'text' : 'password'; e.target.textContent = input.type === 'password' ? 'Show' : 'Hide'; }),
      btn('Save', save, 'primary'), btn('Cancel', () => { editing = null; render(); }));
    wrap.append(input, acts);
    // Focus at once and select the old value, so typing replaces it.
    requestAnimationFrame(() => { input.focus(); input.select(); });
    return wrap;
  }
  const open = shown.has(id);
  wrap.append(open ? el('span', 'value', shown.get(id)) : el('span', 'dots' + (secret ? ' secret' : ''), '••••••••'));
  const acts = el('span', 'acts');
  acts.append(open ? btn('Hide', () => { shown.delete(id); render(); }) : btn('Show', () => send({ type: 'show', id })),
    btn('Copy', () => send({ type: 'copy', id })), btn('Edit', () => send({ type: 'startEdit', id })));
  wrap.append(acts);
  return wrap;
}

function render() {
  const box = $('rows');
  box.textContent = '';
  if (data.length && data[data.length - 1].parts.length === 0) data = data.slice(0, -1);
  data.forEach(row => {
    const r = el('div', 'row'); r.setAttribute('role', 'listitem');
    r.append(el('span', 'num', String(row.line + 1)));
    const t = el('span', 'text');
    const comment = row.parts.length && row.parts[0].text && /^\\s*[#;]/.test(row.parts[0].text);
    row.parts.forEach(p => t.append(p.hidden ? chip(p.hidden, p.secret) : el('span', comment ? 'comment' : '', p.text)));
    r.append(t);
    if (row.name) { const acts = el('span', 'acts'); acts.append(btn('Delete', () => send({ type: 'remove', line: row.line }))); r.append(acts); }
    box.append(r);
  });
  $('all').textContent = allShown ? 'Hide all' : 'Show all';
}

window.addEventListener('message', ({ data: m }) => {
  if (m.type === 'rows') { data = m.rows; shown = new Map(); allShown = false; editing = null; error(''); render(); }
  if (m.type === 'value') { shown.set(m.id, m.value); render(); }
  if (m.type === 'allShown') { allShown = true; render(); }
  if (m.type === 'hideAll') { shown = new Map(); allShown = false; render(); }
  if (m.type === 'editValue') { editing = { id: m.id, value: m.value }; render(); }
  if (m.type === 'error') error(m.text);
  if (m.type === 'added') { $('addForm').hidden = true; $('addName').value = ''; $('addValue').value = ''; }
});
$('all').addEventListener('click', () => { if (allShown) { shown = new Map(); allShown = false; render(); } else send({ type: 'showAll' }); });
$('text').addEventListener('click', () => send({ type: 'openText' }));
if ($('stop')) $('stop').addEventListener('click', () => send({ type: 'stop' }));
if ($('addBtn')) {
  $('addBtn').addEventListener('click', () => { $('addForm').hidden = false; $('addName').focus(); });
  $('addCancel').addEventListener('click', () => { $('addForm').hidden = true; error(''); });
  $('addShow').addEventListener('click', e => { const v = $('addValue'); v.type = v.type === 'password' ? 'text' : 'password'; e.target.textContent = v.type === 'password' ? 'Show' : 'Hide'; });
  const add = () => send({ type: 'add', name: $('addName').value, value: $('addValue').value });
  $('addSave').addEventListener('click', add);
  $('addValue').addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
}
send({ type: 'ready' });
</script></body></html>`;

module.exports = { ProtectedView };
