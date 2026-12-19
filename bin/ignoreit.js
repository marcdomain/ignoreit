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

const MAX_SIZE = 1024 * 1024;
const HELP = `Usage: ignoreit check [folder] [--staged]

Looks for secrets in the files Git would commit: keys ignoreit recognizes (GitHub, AWS, Stripe, Slack,
OpenAI, Anthropic and more), private keys, keys inside Kubernetes Secrets, and committed .env files.

  --staged   only what is staged for the next commit, for a pre-commit hook
  --help     show this help

Files listed in "ignoreit.secretAllow" in .vscode/settings.json are skipped, as in VS Code.
Values are never printed. Exits with 1 when something is found.`;

/** Patterns from ignoreit.secretAllow in the project's .vscode/settings.json. */
const allowList = root => {
  try {
    const data = parse(fs.readFileSync(path.join(root, '.vscode', 'settings.json'), 'utf8')) || {};
    return normalize(data['ignoreit.secretAllow']).map(compile);
  } catch {
    return [];
  }
};

const scanAll = async (root, allowed) => {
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
    scanText(text).forEach(f => found.push({ file, line: f.line + 1, rule: f.rule, encoded: f.encoded }));
  }
  return found;
};

const main = async argv => {
  const args = argv.filter(a => !a.startsWith('--'));
  const flags = new Set(argv.filter(a => a.startsWith('--')));
  if (flags.has('--help') || args[0] !== 'check') {
    console.log(HELP);
    return flags.has('--help') ? 0 : 2;
  }
  let root;
  try {
    root = (await git.git(path.resolve(args[1] || '.'), ['rev-parse', '--show-toplevel'])).trim();
  } catch {
    console.error('ignoreit: not inside a Git repository.');
    return 2;
  }
  const allow = allowList(root);
  const allowed = file => allow.some(test => test(file));
  const found = flags.has('--staged')
    ? (await scanStaged(root, { allow: allowed })).map(f => ({ ...f, line: f.line || 0 }))
    : await scanAll(root, allowed);

  const github = process.env.GITHUB_ACTIONS === 'true';
  found.forEach(f => {
    const what = f.rule === 'secret file' ? 'a secret file Git would commit' : `possible ${f.rule}${f.encoded ? ', base64-encoded in a Kubernetes Secret' : ''}`;
    if (github) console.log(`::error file=${f.file}${f.line ? `,line=${f.line}` : ''},title=ignoreit::${what}`);
    else console.log(`${f.file}${f.line ? `:${f.line}` : ''}  ${what}`);
  });
  const where = flags.has('--staged') ? 'staged changes' : 'files Git would commit';
  if (found.length) {
    console.log(`\nignoreit: ${found.length} possible secret${found.length === 1 ? '' : 's'} in ${where}. Move keys to .env, or list files meant to hold them in "ignoreit.secretAllow".`);
    return 1;
  }
  console.log(`ignoreit: no secrets found in ${where}.`);
  return 0;
};

main(process.argv.slice(2)).then(code => process.exit(code), error => {
  console.error(`ignoreit: ${error.message}`);
  process.exit(2);
});
