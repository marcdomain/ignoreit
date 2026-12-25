#!/usr/bin/env node
// ignoreit check: the same secret checks as the VS Code extension, for CI and Git hooks.
// Prints where a possible secret is and what kind, never the secret itself. Exits with 1 when it finds one.
const fs = require('fs');
const path = require('path');
const { parse } = require('jsonc-parser');
const git = require('../src/git');
const { scanText, isSecretFile } = require('../src/secrets');
const { scanStaged } = require('../src/staged');
const { normalize, compile } = require('../src/patterns');
const shared = require('../src/shared');

const MAX_SIZE = 1024 * 1024;
const HELP = `Usage: ignoreit check [folder] [--staged] [--base <commit>]

Looks for secrets in the files Git would commit: keys ignoreit recognizes (GitHub, AWS, Stripe, Slack,
OpenAI, Anthropic and more), private keys, keys inside Kubernetes Secrets, and committed .env files.

  --staged   only what is staged for the next commit, for a pre-commit hook
  --base     read the exceptions below from this commit, such as the branch a pull request goes to,
             so a change can't excuse its own secrets
  --help     show this help

Files listed in "ignoreit.secretAllow" in .vscode/settings.json are skipped, as in VS Code, and so are
values the team marked "Not a secret" in .ignoreit.json.
Values are never printed. Exits with 1 when something is found.`;

/** Patterns from ignoreit.secretAllow in the project's .vscode/settings.json. */
const allowList = text => {
  const data = parse(text) || {};
  return normalize(Array.isArray(data['ignoreit.secretAllow']) ? data['ignoreit.secretAllow'] : []).map(compile);
};

/** The exceptions: files where secrets are expected, and hashes of values that aren't secrets. */
const exceptions = async (root, base) => {
  const read = async file => {
    try {
      return base ? await git.git(root, ['show', `${base}:${file}`]) : fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      return ''; // the file doesn't exist there
    }
  };
  const allow = allowList(await read('.vscode/settings.json'));
  return { allowed: file => allow.some(test => test(file)), dismissed: shared.parse(await read(shared.FILE)) };
};

/** Text for a GitHub Actions command. A file name could otherwise end the command and start another. */
const escape = text => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/:/g, '%3A').replace(/,/g, '%2C');

const scanAll = async (root, { allowed, dismissed }) => {
  const files = [...new Set([...await git.tracked(root), ...await git.untracked(root)])].filter(f => !allowed(f));
  const found = [];
  for (const file of files) {
    if (isSecretFile(file)) found.push({ file, line: 0, rule: 'secret file' });
    let text;
    try {
      const full = path.join(root, file);
      if (!fs.statSync(full).isFile() || fs.statSync(full).size > MAX_SIZE) continue;
      text = fs.readFileSync(full, 'utf8');
    } catch {
      continue; // deleted, or a submodule
    }
    if (text.includes('\0')) continue;
    scanText(text, dismissed, { file }).forEach(f => found.push({ file, line: f.line + 1, rule: f.rule, encoded: f.encoded }));
  }
  return found;
};

const main = async argv => {
  const at = argv.indexOf('--base');
  const base = at >= 0 ? argv[at + 1] : null;
  const rest = at >= 0 ? argv.filter((_, i) => i !== at && i !== at + 1) : argv;
  const args = rest.filter(a => !a.startsWith('--'));
  const flags = new Set(rest.filter(a => a.startsWith('--')));
  if (flags.has('--help') || args[0] !== 'check') {
    console.log(HELP);
    return flags.has('--help') ? 0 : 2;
  }
  const folder = path.resolve(args[1] || '.');
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
    console.error(`ignoreit: there is no folder ${folder}.`);
    return 2;
  }
  let root;
  try {
    root = (await git.git(folder, ['rev-parse', '--show-toplevel'])).trim();
  } catch (error) {
    if (/dubious ownership/.test(error.message)) {
      console.error('ignoreit: this project belongs to another user, so Git refuses to read it. To allow it, run:\n\n  git config --global --add safe.directory "$PWD"');
    } else if (error.code === 'ENOENT') console.error('ignoreit: Git is not installed.');
    else if (/not a git repository/i.test(error.message)) console.error('ignoreit: not inside a Git repository.');
    else console.error(`ignoreit: Git can't read this project: ${error.message}`);
    return 2;
  }
  if (at >= 0) {
    const known = base && !base.startsWith('-') && await git.git(root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]).catch(() => '');
    if (!known) {
      console.error(`ignoreit: --base needs a commit in this repository${base ? `, and ${base} isn't one` : ''}.`);
      return 2;
    }
  }
  const { allowed, dismissed } = await exceptions(root, base);
  const found = flags.has('--staged')
    ? (await scanStaged(root, { allow: allowed, dismissed })).map(f => ({ ...f, line: f.line || 0 }))
    : await scanAll(root, { allowed, dismissed });

  const github = process.env.GITHUB_ACTIONS === 'true';
  found.forEach(f => {
    const what = f.rule === 'secret file' ? 'a secret file Git would commit' : `possible ${f.rule}${f.encoded ? ', base64-encoded in a Kubernetes Secret' : ''}`;
    if (github) console.log(`::error file=${escape(f.file)}${f.line ? `,line=${f.line}` : ''},title=ignoreit::${what}`);
    else console.log(`${f.file}${f.line ? `:${f.line}` : ''}  ${what}`);
  });
  const where = flags.has('--staged') ? 'staged changes' : 'files Git would commit';
  if (found.length) {
    console.log(`\nignoreit: ${found.length} possible secret${found.length === 1 ? '' : 's'} in ${where}. Move keys to .env, or list files meant to hold them in "ignoreit.secretAllow".${base ? ' Exceptions are read from the target branch, so new ones count once they are merged.' : ''}`);
    return 1;
  }
  console.log(`ignoreit: no secrets found in ${where}.`);
  return 0;
};

main(process.argv.slice(2)).then(code => process.exit(code), error => {
  console.error(`ignoreit: ${error.message}`);
  process.exit(2);
});
