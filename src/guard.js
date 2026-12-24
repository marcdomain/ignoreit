const fs = require('fs');
const os = require('os');
const path = require('path');
const git = require('./git');
const { toRegex } = require('./patterns');

const START = '# ignoreit commit guard';
const END = '# ignoreit commit guard end';
const quote = text => `'${text.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`;

/** Runs before the rest of the hook and stops only on a secret, so other tools in the hook keep working. */
const block = fallback => [
  START,
  'ignoreit_runner="$(git rev-parse --git-common-dir)/ignoreit/pre-commit.js"',
  'if [ -f "$ignoreit_runner" ]; then',
  '  if command -v node >/dev/null 2>&1; then',
  '    node "$ignoreit_runner" || exit 1',
  ...(fallback ? [
    `  elif [ -x ${quote(fallback)} ]; then`,
    `    ELECTRON_RUN_AS_NODE=1 ${quote(fallback)} "$ignoreit_runner" || exit 1`
  ] : []),
  '  else',
  '    echo "ignoreit: Node.js not found, commit was not scanned" >&2',
  '  fi',
  'fi',
  END
];

/** The hook text without ignoreit's lines. A guard from 7.8.1 and earlier has no end line and is all ours. */
const strip = text => {
  let skip = false;
  return text.split(/\r?\n/).filter(line => {
    if (line === START) skip = true;
    else if (skip && line === END) skip = false;
    else return !skip;
    return false;
  });
};

const has = file => fs.existsSync(file) && fs.readFileSync(file, 'utf8').split(/\r?\n/).includes(START);

/** The pre-commit file to edit, and whether it is committed with the project (husky and similar). */
const target = async cwd => {
  const custom = await git.config(cwd, 'core.hooksPath');
  const root = path.normalize((await git.git(cwd, ['rev-parse', '--show-toplevel'])).trim());
  const where = file => path.relative(root, file).split(path.sep).join('/');
  if (!custom) {
    const file = path.join(await git.commonDir(cwd), 'hooks', 'pre-commit');
    return { file, shared: false, where: where(file) };
  }
  let dir = path.resolve(root, custom.replace(/^~(?=$|[\\/])/, os.homedir()));
  // husky 9 points Git at .husky/_, which it rewrites; your own hook is .husky/pre-commit.
  if (path.basename(dir) === '_' && path.basename(path.dirname(dir)) === '.husky') dir = path.dirname(dir);
  const relative = path.relative(root, dir);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('This repository uses a hooks folder outside the project (core.hooksPath), shared with other projects, so ignoreit left it alone.');
  }
  const file = path.join(dir, 'pre-commit');
  return { file, shared: !relative.split(path.sep).includes('.git'), where: where(file) };
};

const statePath = async cwd => path.join(await git.commonDir(cwd), 'ignoreit', 'hook.json');

/** What the hook runs, copied into .git/ignoreit so it works with VS Code closed. */
const SCRIPTS = {
  'secrets.js': path.join(__dirname, 'secrets.js'),
  'shared.js': path.join(__dirname, 'shared.js'),
  // Last, since it needs the others.
  'pre-commit.js': path.join(__dirname, 'hook', 'pre-commit.js')
};

/** Copies the scripts that differ, so a guard turned on by an older version gets the newest checks. */
const copyScripts = dir => Object.entries(SCRIPTS).forEach(([name, source]) => {
  const target = path.join(dir, name);
  const text = fs.readFileSync(source, 'utf8');
  if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === text) return;
  // Written next to it first, so a commit running now never reads half a file.
  const temp = `${target}.${process.pid}`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, target);
});

/** Updates the settings and scripts of a guard that is on. Does nothing when it is off. */
const writeConfig = async (cwd, { allow = [], dismissed = [] }) => {
  const dir = path.join(await git.commonDir(cwd), 'ignoreit');
  if (!fs.existsSync(path.join(dir, 'pre-commit.js'))) return;
  copyScripts(dir);
  const data = { allow: allow.map(toRegex), dismissed };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(data));
};

/** Adds the guard to the top of the pre-commit hook, next to anything already there. */
const install = async (cwd, options = {}) => {
  const { file, shared, where } = await target(cwd);
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const lines = before === null ? [] : strip(before);
  const shebang = lines[0] && lines[0].startsWith('#!') ? lines[0] : null;
  if (shebang && !/\b(?:sh|bash|zsh|dash|ksh)\b/.test(shebang)) {
    throw new Error(`The pre-commit hook is not a shell script, so ignoreit left it alone. Add this line to it: node "$(git rev-parse --git-common-dir)/ignoreit/pre-commit.js"`);
  }
  const dir = path.join(await git.commonDir(cwd), 'ignoreit');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // type:commonjs stops a project's "type": "module" from changing how these load.
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}');
  copyScripts(dir);
  await writeConfig(cwd, options);

  const eol = before && before.includes('\r\n') ? '\r\n' : '\n';
  // A shared hook gets no path from this computer.
  const ours = block(shared ? null : process.execPath);
  const rest = shebang ? lines.slice(1) : lines;
  const created = before === null || !rest.some(l => l.trim());
  // A hook without a #! line (husky 9) is run by sh, so it gets none.
  const head = shebang ? [shebang] : created ? ['#!/bin/sh'] : [];
  const text = [...head, ...ours, ...(created ? [] : rest)].join(eol).replace(/(?:\r?\n)*$/, eol);
  fs.writeFileSync(file, text);
  if (before === null || created) fs.chmodSync(file, 0o755);
  const old = fs.existsSync(await statePath(cwd)) ? JSON.parse(fs.readFileSync(await statePath(cwd), 'utf8')) : null;
  const mine = old && old.file === file ? old.created : created;
  fs.writeFileSync(await statePath(cwd), JSON.stringify({ file, created: mine }));
  return { file, shared, where, existing: !mine };
};

const gitDir = cwd => {
  let dir = path.join(cwd, '.git');
  if (fs.statSync(dir).isFile()) {
    dir = path.resolve(cwd, fs.readFileSync(dir, 'utf8').replace(/^gitdir:\s*/, '').trim());
    const common = path.join(dir, 'commondir');
    if (fs.existsSync(common)) dir = path.resolve(dir, fs.readFileSync(common, 'utf8').trim());
  }
  return dir;
};

/** Synchronous, so the sidebar can draw without waiting. Follows worktree links to the shared .git folder. */
const isInstalled = cwd => {
  try {
    const dir = gitDir(cwd);
    const state = path.join(dir, 'ignoreit', 'hook.json');
    const file = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')).file : path.join(dir, 'hooks', 'pre-commit');
    return has(file);
  } catch (_) {
    return false;
  }
};

const uninstall = async cwd => {
  const common = await git.commonDir(cwd);
  const state = await statePath(cwd);
  const saved = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : null;
  const files = [...new Set([saved && saved.file, path.join(common, 'hooks', 'pre-commit')].filter(Boolean))];
  files.filter(has).forEach(file => {
    const text = fs.readFileSync(file, 'utf8');
    const rest = strip(text);
    const empty = !rest.some(l => l.trim() && !l.startsWith('#!'));
    if (empty && (!saved || saved.file !== file || saved.created)) fs.unlinkSync(file);
    else fs.writeFileSync(file, rest.join(text.includes('\r\n') ? '\r\n' : '\n'));
  });
  ['config.json', 'package.json', ...Object.keys(SCRIPTS), 'hook.json'].forEach(name => {
    const file = path.join(common, 'ignoreit', name);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  });
};

module.exports = { install, uninstall, writeConfig, isInstalled };
