const vscode = require('vscode');
const path = require('path');
const text = require('./aiText');
const { aiError } = require('./ai');

/** Findings in open and scanned files, as plain lines without values: "src/app.js:12 GitHub token". */
const findingLines = (secrets, only) => {
  const lines = [];
  secrets.diagnostics.forEach((uri, list) => {
    const file = vscode.workspace.asRelativePath(uri, false);
    if (only && !only.some(p => file === p || file.startsWith(p.replace(/\/?$/, '/')))) return;
    list.forEach(d => lines.push(`${file}:${d.range.start.line + 1} ${d.message.replace(/\. .*$/, '').replace(/^Possible /, 'possible ')}`));
  });
  return lines;
};

/**
 * @ignoreit in the chat view, and a tool AI agents can call to check files for secrets. Both are only
 * registered when the editor has these APIs, so older VS Code and other editors are unaffected.
 */
const registerChat = (context, app, ai, commandsOf) => {
  const disposables = [];
  if (vscode.chat && typeof vscode.chat.createChatParticipant === 'function') {
    const participant = vscode.chat.createChatParticipant('ignoreit.chat', async (request, _context, stream, token) => {
      const button = (command, title, args = []) => stream.button && stream.button({ command, title, arguments: args });
      try {
        switch (request.command) {
          case 'scan': {
            stream.progress('Looking for secrets in every file Git would commit');
            const cancel = new vscode.CancellationTokenSource();
            token.onCancellationRequested(() => cancel.cancel());
            await app.secrets.scanWorkspace((vscode.workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file'), cancel.token);
            const found = findingLines(app.secrets);
            const issues = app.issues();
            stream.markdown(found.length ? `**${found.length} possible secret${found.length > 1 ? 's' : ''}** (values are never shown here):\n\n${found.slice(0, 50).map(l => `- ${l}`).join('\n')}\n\n` : 'No secrets found in files Git would commit.\n\n');
            if (issues.length) stream.markdown(`**Also:**\n\n${issues.slice(0, 20).map(l => `- ${l}`).join('\n')}\n\n`);
            button('ignoreit.protection.focus', 'Open the ignoreit panel');
            if (found.length) button('workbench.actions.view.problems', 'Show in Problems');
            return;
          }
          case 'gitignore':
            stream.markdown('Asking your AI model which untracked files to ignore. Only file names are sent. You pick what to add.\n\n');
            await commandsOf.suggestIgnore();
            return;
          case 'example':
            stream.markdown('Adding a comment to each variable in `.env.example`. Only the names are sent.\n\n');
            await commandsOf.describeExample();
            return;
          case 'protect': {
            const lines = [...app.results].map(([folder, result]) => {
              const tools = result.tools || [];
              return `- **${path.basename(folder)}**: ${tools.length ? `${tools.join(', ')} can't read the files on your list` : 'no AI tool detected'}`;
            });
            stream.markdown(`${lines.join('\n') || 'Open a Git repository first.'}\n\nignoreit adds your list to each AI tool's ignore file, and deny rules for Claude Code. Pick more tools, such as ones you run in a terminal:\n\n`);
            button('ignoreit.blockAiTools', 'Choose AI tools');
            return;
          }
          default: {
            // A question: answered by the chat's model with a summary of findings, never values or file contents.
            const summary = [...findingLines(app.secrets).slice(0, 30), ...app.issues().slice(0, 20)];
            const prompt = [
              'You are ignoreit, a VS Code extension that keeps secrets out of Git, AI tools and screen shares.',
              'Features: ignore files on a list automatically, hide secret values on screen, Move to .env, a commit guard, Git history scan, AI tool ignore files, Copy without secrets.',
              'Answer the developer briefly and practically. Never ask them to paste a secret.',
              summary.length ? `Current findings in their project (no values):\n${summary.join('\n')}` : 'ignoreit found nothing to fix in their project right now.',
              `Question: ${request.prompt}`
            ].join('\n');
            const model = request.model || await ai.model();
            const reply = await ai.ask(prompt, token, model);
            stream.markdown(text.redact(reply));
            button('ignoreit.showStatus', 'Open ignoreit');
          }
        }
      } catch (error) {
        stream.markdown(`ignoreit: ${aiError(error)}`);
      }
    });
    participant.iconPath = vscode.Uri.joinPath(context.extensionUri, 'brand', 'ignoreit-app-icon.png');
    disposables.push(participant);
  }

  if (vscode.lm && typeof vscode.lm.registerTool === 'function') {
    disposables.push(vscode.lm.registerTool('ignoreit_findSecrets', {
      async invoke(options, token) {
        const paths = Array.isArray(options.input && options.input.paths) ? options.input.paths.map(String) : null;
        if (paths) {
          for (const p of paths) {
            if (token.isCancellationRequested) break;
            const uri = path.isAbsolute(p) ? vscode.Uri.file(p) : (vscode.workspace.workspaceFolders || [])[0]
              && vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, p);
            if (!uri) continue;
            try {
              await app.secrets.check(await vscode.workspace.openTextDocument(uri));
            } catch (_) { /* a folder, or a file that does not exist */ }
          }
        }
        const found = findingLines(app.secrets, paths && paths.map(p => vscode.workspace.asRelativePath(p, false)));
        const answer = found.length
          ? `Possible secrets (values withheld):\n${found.join('\n')}\nDo not copy these values. Read them from environment variables instead (for example process.env.NAME) and keep them in .env, which is ignored by Git.`
          : 'No secrets found.';
        return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(answer)]);
      },
      prepareInvocation() {
        return { invocationMessage: 'ignoreit: checking for secrets' };
      }
    }));
  }

  context.subscriptions.push(...disposables);
};

module.exports = { registerChat, findingLines };
