const { git } = require('./git');
const { scanText, isSecretFile, encodedOnLines, plainConfig } = require('./secrets');

const unquote = name => (name.startsWith('"') && name.endsWith('"')
  ? name.slice(1, -1).replace(/\\(["\\])/g, '$1').replace(/\\t/g, '\t')
  : name);

/** Possible secrets in what is staged for the next commit, as {file, line, rule, hash}. Values are never returned. */
const scanStaged = async (cwd, { dismissed = [], allow = () => false } = {}) => {
  const base = ['-c', 'core.quotePath=false', 'diff', '--cached', '--no-color', '--no-ext-diff', '--no-textconv', '--diff-filter=ACMRT'];
  const names = (await git(cwd, [...base, '--name-only', '-z'])).split('\0').filter(f => f && !allow(f));
  if (!names.length) return [];
  const found = names.filter(isSecretFile).map(file => ({ file, line: 0, rule: 'secret file', hash: null }));
  const keep = new Set(names);
  const diff = await git(cwd, [...base, '-U0']);
  let file = null;
  let line = 0;
  let added = [];
  let header = false;
  const yaml = [];
  const flush = () => {
    if (file && keep.has(file) && added.length) {
      scanText(added.map(a => a[1]).join('\n'), dismissed, { file }).filter(f => !f.encoded)
        .forEach(f => found.push({ file, line: added[f.line][0], rule: f.rule, hash: f.hash, ...(f.bare ? { bare: true } : {}) }));
      if (/\.ya?ml$/i.test(file)) yaml.push({ file, lines: new Set(added.map(([n]) => n - 1)) });
    }
    added = [];
  };
  diff.split('\n').forEach(text => {
    if (text.startsWith('diff --git ')) {
      flush();
      file = null;
      header = true;
    } else if (header && text.startsWith('+++ ')) {
      const name = unquote(text.slice(4));
      file = name === '/dev/null' ? null : name.replace(/^b\//, '');
    } else if (text.startsWith('@@ ')) {
      header = false;
      line = Number((/\+(\d+)/.exec(text) || [0, 1])[1]);
    } else if (!header && text.startsWith('+') && file) added.push([line++, text.slice(1)]);
  });
  flush();
  const encrypted = new Set();
  for (const { file: name, lines } of yaml) {
    const text = await git(cwd, ['show', `:${name}`]).catch(() => '');
    if (!plainConfig(text)) encrypted.add(name);
    encodedOnLines(text, lines, dismissed).forEach(f => found.push({ file: name, line: f.line + 1, rule: f.rule, hash: f.hash, encoded: true }));
  }
  return found.filter(f => !(f.bare && encrypted.has(f.file)));
};

/** Whether the last commit has this secret in this file. `file` is relative to `root`, with /. */
const inHead = async (root, file, hash, rule) => {
  try {
    const text = await git(root, ['show', `HEAD:${file}`]);
    return scanText(text, [], { file }).some(f => (hash ? f.hash === hash : f.rule === rule));
  } catch (_) {
    return false; // no commits yet, or the file is new
  }
};

/** Removes files from the staging area only; the changes stay on disk. */
const unstage = async (cwd, files) => {
  const head = await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], { okCodes: [0, 1] });
  const args = head.trim() ? ['reset', '-q', 'HEAD'] : ['rm', '--cached', '-q', '-r'];
  return git(cwd, ['--literal-pathspecs', ...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: files.join('\0') + '\0' });
};

module.exports = { scanStaged, unstage, inHead };
