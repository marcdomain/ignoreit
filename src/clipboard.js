const vscode = require('vscode');

let timer;

/** Copies a secret, and clears it after a while unless something else was copied since. */
const copySecret = async value => {
  await vscode.env.clipboard.writeText(value);
  clearTimeout(timer);
  const seconds = Number(vscode.workspace.getConfiguration('ignoreit').get('clearClipboardAfter', 0));
  const clears = seconds > 0;
  if (clears) {
    timer = setTimeout(async () => {
      try {
        if (await vscode.env.clipboard.readText() === value) await vscode.env.clipboard.writeText('');
      } catch (_) { /* the clipboard is busy or gone */ }
    }, seconds * 1000);
  }
  vscode.window.setStatusBarMessage(`$(check) ignoreit: value copied${clears ? `, cleared in ${seconds} seconds` : ''}`, 2500);
};

module.exports = { copySecret };
