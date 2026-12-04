const fs = require('fs');
const path = require('path');
const git = require('./git');
const { toRegex } = require('./patterns');

const MARKER = '# ignoreit commit guard';
const quote = text => `'${text.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`;

const script = fallback => `#!/bin/sh
${MARKER}
runner="$(git rev-parse --git-common-dir)/ignoreit/pre-commit.js"
[ -f "$runner" ] || exit 0
if command -v node >/dev/null 2>&1; then
  exec node "$runner"
elif [ -x ${quote(fallback)} ]; then
  ELECTRON_RUN_AS_NODE=1 exec ${quote(fallback)} "$runner"
fi
echo "ignoreit: Node.js not found, commit was not scanned" >&2
exit 0
`;

const hookPath = async cwd => {
  if (await git.config(cwd, 'core.hooksPath')) {
    throw new Error('This repository uses a custom hooks folder (core.hooksPath), so ignoreit left it alone.');
  }
  return path.join(await git.commonDir(cwd), 'hooks', 'pre-commit');
};

const isOurs = file => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(MARKER);

const writeConfig = async (cwd, { allow = [], dismissed = [] }) => {
  const dir = path.join(await git.commonDir(cwd), 'ignoreit');
  if (!fs.existsSync(dir)) return;
  const data = { allow: allow.map(toRegex), dismissed };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(data));
};

const install = async (cwd, options = {}) => {
  const file = await hookPath(cwd);
  if (fs.existsSync(file) && !isOurs(file)) {
    throw new Error('A pre-commit hook already exists, so ignoreit left it alone.');
  }
  const dir = path.join(await git.commonDir(cwd), 'ignoreit');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // type:commonjs stops a project's "type": "module" from changing how these load.
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}');
  fs.copyFileSync(path.join(__dirname, 'hook', 'pre-commit.js'), path.join(dir, 'pre-commit.js'));
  fs.copyFileSync(path.join(__dirname, 'secrets.js'), path.join(dir, 'secrets.js'));
  await writeConfig(cwd, options);
  fs.writeFileSync(file, script(process.execPath), { mode: 0o755 });
  fs.chmodSync(file, 0o755);
};

/** Synchronous, so the sidebar can draw without waiting. Follows worktree links to the shared .git folder. */
const isInstalled = cwd => {
  try {
    let dir = path.join(cwd, '.git');
    if (fs.statSync(dir).isFile()) {
      dir = path.resolve(cwd, fs.readFileSync(dir, 'utf8').replace(/^gitdir:\s*/, '').trim());
      const common = path.join(dir, 'commondir');
      if (fs.existsSync(common)) dir = path.resolve(dir, fs.readFileSync(common, 'utf8').trim());
    }
    return isOurs(path.join(dir, 'hooks', 'pre-commit'));
  } catch (_) {
    return false;
  }
};

const uninstall = async cwd => {
  const common = await git.commonDir(cwd);
  const file = path.join(common, 'hooks', 'pre-commit');
  if (isOurs(file)) fs.unlinkSync(file);
  ['config.json', 'package.json', 'pre-commit.js', 'secrets.js'].forEach(name => {
    const target = path.join(common, 'ignoreit', name);
    if (fs.existsSync(target)) fs.unlinkSync(target);
  });
};

module.exports = { install, uninstall, writeConfig, isInstalled };
