const { spawn } = require('child_process');
const readline = require('readline');
const { git } = require('./git');
const { scanText } = require('./secrets');

const MARK = 'ignoreit-commit ';

const unquote = name => (name.startsWith('"') && name.endsWith('"')
  ? name.slice(1, -1).replace(/\\(["\\])/g, '$1').replace(/\\t/g, '\t').replace(/\\n/g, '\n')
  : name);

/** Commit ids at the tip of every ref. Used to scan only commits made since the last scan. */
const tips = async cwd => {
  const out = await git(cwd, ['for-each-ref', '--format=%(objectname)']);
  const head = await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], { okCodes: [0, 1] });
  return [...new Set(`${out}\n${head}`.split(/\s+/).filter(Boolean))].sort();
};

/**
 * Reads the output of `git log -p` and returns secrets in added lines, as
 * {commit, time, file, line, rule, hash}. Each secret is reported once, at the commit that added it.
 * The secret itself is never returned.
 */
const parseLog = ({ dismissed = [], allow = () => false } = {}) => {
  const found = new Map();
  let commit = null;
  let time = 0;
  let file = null;
  let header = false;
  let next = 0;
  const take = line => {
    if (line.startsWith(MARK)) {
      [commit, time] = line.slice(MARK.length).split(' ');
      time = Number(time) * 1000;
      header = false;
      return;
    }
    if (line.startsWith('diff --git ')) {
      header = true;
      file = null;
      return;
    }
    if (header) {
      if (line.startsWith('+++ ')) {
        const name = unquote(line.slice(4));
        file = name === '/dev/null' ? null : name.replace(/^b\//, '');
      } else if (line.startsWith('@@ ')) header = false;
      else return;
    }
    if (line.startsWith('@@ ')) {
      const match = /\+(\d+)/.exec(line);
      next = match ? Number(match[1]) : 0;
      return;
    }
    if (!line.startsWith('+') || !file || !commit) return;
    const lineNo = next++;
    if (allow(file)) return;
    scanText(line.slice(1), dismissed, { file }).forEach(f => {
      // One line can't tell whether a YAML value is encrypted, so only known formats and quoted ones count there.
      if (f.bare && /\.ya?ml$/i.test(file)) return;
      const key = f.hash ? `${file}\0${f.hash}` : `${file}\0${commit}\0${lineNo}`;
      // The log runs newest first, so the last one seen is the commit that added the secret.
      found.set(key, { commit, time, file, line: lineNo, rule: f.rule, hash: f.hash });
    });
  };
  return { take, results: () => [...found.values()] };
};

/** Scans the history of every branch. `since` skips commits reachable from those ids. */
const scanHistory = (cwd, { since = [], dismissed, allow, token } = {}) => new Promise((resolve, reject) => {
  const args = ['-c', 'core.quotePath=false', 'log', '--all', '-p', '-U0', '--no-color', '--no-ext-diff',
    '--no-renames', '--no-textconv', `--format=${MARK}%H %ct`];
  if (since.length) args.push('--not', ...since);
  const child = spawn('git', args, { cwd, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  const parser = parseLog({ dismissed, allow });
  const err = [];
  let cancelled = false;
  const cancel = token && token.onCancellationRequested(() => {
    cancelled = true;
    child.kill();
  });
  readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', parser.take);
  child.stderr.on('data', d => err.push(d));
  child.on('error', reject);
  child.on('close', code => {
    if (cancel) cancel.dispose();
    if (cancelled) return resolve(null);
    if (code === 0) return resolve(parser.results());
    const message = Buffer.concat(err).toString('utf8').trim();
    // A repository with no commits yet has no history to scan.
    if (/does not have any commits|bad default revision|unknown revision/.test(message) && !since.length) return resolve([]);
    reject(new Error(message || `git log exited with ${code}`));
  });
});

const key = f => `${f.file}\0${f.hash || `${f.commit}\0${f.line}`}`;

/** Adds new findings to old ones. An older commit wins, since it is where the secret first appeared. */
const merge = (old, fresh) => {
  const all = new Map(old.map(f => [key(f), f]));
  fresh.forEach(f => {
    const existing = all.get(key(f));
    if (!existing || f.time < existing.time) all.set(key(f), f);
  });
  return [...all.values()].sort((a, b) => b.time - a.time);
};

module.exports = { scanHistory, parseLog, tips, merge, key };
