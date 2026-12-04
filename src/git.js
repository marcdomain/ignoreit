const { spawn } = require('child_process');
const path = require('path');

const git = (cwd, args, { input, okCodes = [0] } = {}) => new Promise((resolve, reject) => {
  const child = spawn('git', args, { cwd, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  const out = [];
  const err = [];
  child.stdout.on('data', d => out.push(d));
  child.stderr.on('data', d => err.push(d));
  child.stdin.on('error', () => {}); // git may exit before reading all input
  child.on('error', reject);
  child.on('close', code => okCodes.includes(code)
    ? resolve(Buffer.concat(out).toString('utf8'))
    : reject(new Error(Buffer.concat(err).toString('utf8').trim() || `git ${args[0]} exited with ${code}`)));
  child.stdin.end(input || '');
});

const split = out => out.split('\0').filter(Boolean);
const line = out => out.replace(/\r?\n$/, '');

const tracked = async cwd => [...new Set(split(await git(cwd, ['ls-files', '-c', '-z'])))];
const isTracked = async (cwd, file) => Boolean(await git(cwd, ['--literal-pathspecs', 'ls-files', '-z', '--', file]));
const untracked = async cwd => split(await git(cwd, ['ls-files', '-o', '--exclude-standard', '-z']));
const ignored = async cwd => split(await git(cwd, ['ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z']));

/** Map of path -> {source, line, pattern}, for paths some rule decides. A "!" pattern means not ignored. */
const checkIgnore = async (cwd, paths) => {
  if (!paths.length) return new Map();
  const out = await git(cwd, ['check-ignore', '-v', '-z', '--stdin', '--no-index'], { input: paths.join('\0') + '\0', okCodes: [0, 1] });
  const f = out.split('\0');
  const result = new Map();
  for (let i = 0; i + 3 < f.length; i += 4) result.set(f[i + 3], { source: f[i], line: Number(f[i + 1]), pattern: f[i + 2] });
  return result;
};

const isIgnored = rule => Boolean(rule) && !rule.pattern.startsWith('!');

/** Removes paths from the index only. Files on disk are kept. */
const stopTracking = (cwd, paths) => git(cwd,
  ['--literal-pathspecs', 'rm', '-r', '--cached', '--quiet', '--pathspec-from-file=-', '--pathspec-file-nul'],
  { input: paths.join('\0') + '\0' });

const locate = async file => {
  const cwd = path.dirname(file);
  const root = path.normalize(line(await git(cwd, ['rev-parse', '--show-toplevel'])));
  const prefix = line(await git(cwd, ['rev-parse', '--show-prefix']));
  return { root, relative: prefix + path.basename(file) };
};

const gitPath = async (cwd, name) => path.resolve(cwd, line(await git(cwd, ['rev-parse', '--git-path', name])));
const commonDir = async cwd => path.resolve(cwd, line(await git(cwd, ['rev-parse', '--git-common-dir'])));
const config = async (cwd, key) => line(await git(cwd, ['config', '--get', key], { okCodes: [0, 1] }));

module.exports = { git, tracked, isTracked, untracked, ignored, checkIgnore, isIgnored, stopTracking, locate, gitPath, commonDir, config };
