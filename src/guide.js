/** The "how to fix this" page for a secret ignoreit can't move by itself. It never contains the value. */

const STORES = [
  ['AWS Secrets Manager', 'https://github.com/aws-actions/aws-secretsmanager-get-secrets', 'aws-actions/aws-secretsmanager-get-secrets'],
  ['HashiCorp Vault', 'https://github.com/hashicorp/vault-action', 'hashicorp/vault-action'],
  ['Google Secret Manager', 'https://github.com/google-github-actions/get-secretmanager-secrets', 'google-github-actions/get-secretmanager-secrets'],
  ['Azure Key Vault', 'https://learn.microsoft.com/azure/developer/github/github-key-vault', 'Azure/login, then az keyvault'],
  ['1Password', 'https://github.com/1Password/load-secrets-action', '1password/load-secrets-action'],
  ['Doppler', 'https://github.com/DopplerHQ/secrets-fetch-action', 'dopplerhq/secrets-fetch-action']
];

const esc = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const button = (action, label, primary) => `<button data-action="${action}"${primary ? ' class="primary"' : ''}>${esc(label)}</button>`;
const step = (n, title, body) => `<section><h2><span>${n}</span>${title}</h2>${body}</section>`;

const workflow = ({ name, secretsUrl }) => [
  ['Add it as a repository secret', `<p>Name it <input id="name" value="${esc(name)}" spellcheck="false" aria-label="Secret name">, then paste the value.</p>
    <p>${button('copyValue', 'Copy the value', true)} ${secretsUrl ? button('openSecrets', 'Open repository secrets') : '<em>Open your repository on GitHub: Settings › Secrets and variables › Actions.</em>'}</p>`],
  ['Use the secret in the workflow', `<p>Replace the value with <code id="ref">\${{ secrets.${esc(name)} }}</code>.</p>
    <p>${button('replace', 'Replace it in the workflow', true)} ${button('copyRef', 'Copy')}</p>`],
  ['Using another secret store?', `<p>Load the value with your store's GitHub Action and use <code>\${{ env.NAME }}</code> instead. Each one needs a login step for your account.</p>
    <ul>${STORES.map(([label, url, action]) => `<li><a href="${url}">${esc(label)}</a> <small>${esc(action)}</small></li>`).join('')}</ul>`]
];

const tasks = () => [
  ['Move the value out of tasks.json', `<p>Tasks can't read <code>.env</code> by themselves. Either:</p>
    <ul><li>Load <code>.env</code> in the command, for example <code>npx dotenv -e .env -- npm start</code></li>
    <li>Or use <code>\${env:NAME}</code>, which reads a variable set in your shell before VS Code starts</li></ul>`]
];

/** HTML for the guide. `committed` adds the revoke step, since an old commit keeps the value. */
const guideHtml = ({ kind, rule, name, file, committed, revokeSite, secretsUrl, nonce, cspSource }) => {
  const steps = (kind === 'workflow' ? workflow({ name, secretsUrl }) : tasks());
  if (committed) {
    steps.push(['Revoke the old one', `<p>It is already in a commit, so anyone with a copy of the repository can still find it. Replace it where it was issued.</p>
      ${revokeSite ? `<p>${button('revoke', `Revoke at ${revokeSite}`, true)}</p>` : ''}`]);
  }
  const title = kind === 'workflow' ? 'A secret is hard-coded in a GitHub Actions workflow' : 'A secret is hard-coded in tasks.json';
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);max-width:720px;margin:0 auto;padding:24px 20px 40px;line-height:1.5}
h1{font-size:1.45em;margin:0 0 4px}.sub{color:var(--vscode-descriptionForeground);margin:0 0 24px}
section{border:1px solid var(--vscode-panel-border,#8884);border-radius:8px;padding:14px 18px;margin:0 0 14px}
h2{font-size:1.05em;margin:0 0 8px;display:flex;align-items:center;gap:10px}
h2 span{background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);border-radius:50%;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;font-size:.8em;flex:none}
p{margin:6px 0}code{font-family:var(--vscode-editor-font-family);background:var(--vscode-textCodeBlock-background);padding:1px 5px;border-radius:4px}
button{font:inherit;padding:5px 12px;border-radius:4px;border:1px solid var(--vscode-button-border,transparent);cursor:pointer;background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);margin:4px 6px 0 0}
button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}button:hover{filter:brightness(1.1)}
input{font-family:var(--vscode-editor-font-family);background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border,#8886);border-radius:4px;padding:3px 6px;width:16em}
a{color:var(--vscode-textLink-foreground)}small{color:var(--vscode-descriptionForeground);margin-left:6px}ul{margin:6px 0;padding-left:20px}
</style></head><body>
<h1>${title}</h1><p class="sub">Possible ${esc(rule)} in ${esc(file)}. Anyone who can read the repository can see it.</p>
${steps.map(([t, body], i) => step(i + 1, esc(t), body)).join('\n')}
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const input = document.getElementById('name');
const ref = document.getElementById('ref');
const name = () => (input ? input.value.trim() : '');
if (input) input.addEventListener('input', () => { ref.textContent = '\${{ secrets.' + (name() || 'NAME') + ' }}'; });
document.body.addEventListener('click', e => {
  const action = e.target.dataset && e.target.dataset.action;
  if (action) vscode.postMessage({ action, name: name() });
});
</script></body></html>`;
};

/** The "new repository secret" page for a GitHub remote URL, or null. */
const secretsPage = remote => {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(remote || '');
  return m ? `https://github.com/${m[1]}/${m[2]}/settings/secrets/actions/new` : null;
};

/** A valid GitHub secret name, or a reason it is not. */
const checkName = name => (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? 'Use letters, numbers and _, not starting with a number'
  : /^GITHUB_/i.test(name) ? 'GitHub does not allow names starting with GITHUB_' : null);

module.exports = { guideHtml, secretsPage, checkName, STORES };
