const REPO = 'https://github.com/marcdomain/ignoreit';
const SITE = 'https://marcdomain.dev';

/** A new-issue link with versions filled in. Never includes files, settings or secrets. */
const issueUrl = (kind, { version, vscode, os }) => {
  const problem = kind === 'problem';
  const body = problem
    ? `**What happened?**\n\n\n**What did you expect?**\n\n\n**Steps to reproduce**\n1. \n\n---\nignoreit ${version} · VS Code ${vscode} · ${os}\n`
    : `**What would you like ignoreit to do?**\n\n\n**Why would it help?**\n\n\n---\nignoreit ${version}\n`;
  return `${REPO}/issues/new?title=${encodeURIComponent(problem ? '' : 'Idea: ')}&body=${encodeURIComponent(body)}`;
};

module.exports = { REPO, SITE, issueUrl };
