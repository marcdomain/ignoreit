const vscode = require('vscode');
const { redact } = require('./aiText');

/**
 * Uses the AI model the editor already has, such as GitHub Copilot, through VS Code's Language Model API.
 * There is no API key and no account of ignoreit's own. Editors without the API, or without a model,
 * simply don't show the AI buttons.
 */
const NO_MODEL = 'No AI model is available in this editor. Install and sign in to GitHub Copilot, or another extension that provides models, then try again.';

const supported = () => Boolean(vscode.lm && typeof vscode.lm.selectChatModels === 'function' && vscode.LanguageModelChatMessage);

class Ai {
  constructor() {
    this.ready = false;
    this.disposables = [];
    if (supported() && vscode.lm.onDidChangeChatModels) this.disposables.push(vscode.lm.onDidChangeChatModels(() => this.refresh()));
  }

  /** Updates the ignoreit.aiAvailable context key, which shows or hides the AI buttons. */
  async refresh() {
    let ready = false;
    try {
      ready = supported() && (await vscode.lm.selectChatModels()).length > 0;
    } catch (_) { /* no models */ }
    this.ready = ready;
    await vscode.commands.executeCommand('setContext', 'ignoreit.aiAvailable', ready);
    if (this.onChange) this.onChange();
    return ready;
  }

  async model() {
    if (!supported()) return null;
    const all = await vscode.lm.selectChatModels();
    // Prefer a Copilot model when there are several: it is what most people have signed in to.
    return all.find(m => m.vendor === 'copilot' && !/mini|nano/i.test(m.family)) || all.find(m => m.vendor === 'copilot') || all[0] || null;
  }

  /**
   * Sends one prompt and returns the reply text. The prompt is redacted again here, so nothing that looks
   * like a secret leaves the machine even if a caller forgot to.
   */
  async ask(prompt, token, model) {
    const chosen = model || await this.model();
    if (!chosen) throw new Error(NO_MODEL);
    const safe = redact(prompt);
    const response = await chosen.sendRequest([vscode.LanguageModelChatMessage.User(safe)],
      { justification: 'ignoreit sends variable names, file names and the shape of a value. It never sends secret values.' },
      token || new vscode.CancellationTokenSource().token);
    let text = '';
    for await (const part of response.text) text += part;
    return text;
  }

  dispose() {
    this.disposables.forEach(d => d.dispose());
  }
}

/** A readable message for a failed AI request. */
const aiError = error => {
  if (vscode.LanguageModelError && error instanceof vscode.LanguageModelError) {
    if (/NoPermissions/i.test(error.code)) return 'ignoreit is not allowed to use the AI model. Allow it when VS Code asks, or in the Accounts menu: Manage Language Model Access.';
    if (/Blocked/i.test(error.code)) return 'The AI model is busy or over its limit. Try again in a minute.';
    if (/NotFound/i.test(error.code)) return NO_MODEL;
  }
  return error && error.message ? error.message : String(error);
};

module.exports = { Ai, supported, aiError, NO_MODEL };
