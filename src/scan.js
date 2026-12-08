const fs = require('fs');
const path = require('path');
const git = require('./git');
const env = require('./env');
const patterns = require('./patterns');
const { shipped } = require('./ship');

const read = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const isExtraFile = name => /^\.[\w-]+ignore$/.test(name) && name !== '.gitignore';
const isAiFile = name => /^\.[\w-]+(?:ignore|exclude)$/.test(name) && name !== '.gitignore';

/** Appends rules to an ignore file and returns the ones that were new. */
const addRules = (file, rules) => {
  const result = patterns.appendRules(read(file) || '', rules);
  if (result.added.length) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, result.content);
  }
  return result.added;
};

const dropRules = (file, rules) => {
  const content = read(file);
  if (content === null) return;
  const next = patterns.removeRules(content, rules);
  if (next.trim()) fs.writeFileSync(file, next);
  else fs.unlinkSync(file);
};

/**
 * Scans one project. Returns null when it is not a git repository root.
 * `suppressed` holds rules the user has undone, which must not be added again. `suppressedExtra`
 * holds "file:pattern" entries undone in one of the other ignore files.
 */
const scanFolder = async (folder, options = {}) => {
  if (!fs.existsSync(path.join(folder, '.git'))) return null;
  const list = patterns.normalize(options.array);
  const suppressed = new Set(options.suppressed || []);
  const suppressedExtra = new Set(options.suppressedExtra || []);
  const [tracked, untracked, ignored] = await Promise.all([git.tracked(folder), git.untracked(folder), git.ignored(folder)]);

  const gitignore = path.join(folder, '.gitignore');
  const existing = new Set(patterns.rulesOf(read(gitignore) || ''));
  const matches = list.map(pattern => {
    const test = patterns.compile(pattern);
    return { pattern, tracked: tracked.filter(test), untracked: untracked.filter(test), ignored: ignored.filter(test) };
  });

  // A path the user re-included with a "!" rule is a deliberate choice, so it is left alone.
  const candidates = [...new Set([].concat(...matches.map(m => m.tracked.concat(m.untracked))))];
  const rules = await git.checkIgnore(folder, candidates);
  const reincluded = file => rules.has(file) && !git.isIgnored(rules.get(file));

  const wanted = matches
    .filter(m => !suppressed.has(m.pattern) && !existing.has(m.pattern))
    .filter(m => m.tracked.concat(m.untracked).some(file => !rules.has(file)))
    .map(m => m.pattern);
  const added = wanted.length ? addRules(gitignore, wanted) : [];

  const extras = [];
  const present = matches
    .filter(m => !suppressed.has(m.pattern))
    .filter(m => m.ignored.length || m.tracked.concat(m.untracked).some(file => !reincluded(file)))
    .map(m => m.pattern);
  // Files for other tools. AI tool files are created when needed, since those tools may read
  // files Git ignores. Others are only changed when they exist: a new .npmignore would make npm
  // stop honouring .gitignore.
  const targets = new Map();
  (options.additionalFiles || []).filter(isExtraFile).forEach(name => targets.set(name, false));
  (options.aiFiles || []).filter(isAiFile).forEach(name => targets.set(name, true));
  targets.forEach((create, name) => {
    const file = path.join(folder, name);
    const wanted = present.filter(p => !suppressedExtra.has(`${name}:${p}`));
    if (!wanted.length || (!create && !fs.existsSync(file))) return;
    const bare = new Set(patterns.rulesOf(read(file) || '').map(r => r.replace(/^\*\*\//, '').replace(/^\//, '').replace(/\/$/, '')));
    const pending = wanted.filter(p => !bare.has(p.replace(/^\//, '').replace(/\/$/, '')));
    const done = new Set(pending.length ? addRules(file, pending.map(p => patterns.translate(name, p))) : []);
    pending.forEach(pattern => {
      const rule = patterns.translate(name, pattern);
      if (done.has(rule)) extras.push({ name, pattern, rule });
    });
  });

  const envFiles = [...new Set([...tracked, ...untracked, ...ignored])]
    .filter(file => path.posix.basename(file) === '.env')
    .map(file => path.join(folder, file))
    .filter(file => fs.existsSync(file) && fs.statSync(file).isFile());
  if (options.updateEnvExample && list.includes('.env')) {
    envFiles.forEach(file => {
      const next = env.buildExample(fs.readFileSync(file, 'utf8'), read(`${file}.example`));
      if (next !== null) fs.writeFileSync(`${file}.example`, next);
    });
  }
  const missing = envFiles
    .map(file => ({ file, keys: env.missingKeys(fs.readFileSync(file, 'utf8'), read(`${file}.example`) || '') }))
    .filter(m => m.keys.length);
  const extra = envFiles
    .map(file => ({ file, example: read(`${file}.example`) }))
    .filter(m => m.example !== null)
    .map(m => ({ file: m.file, keys: env.undocumented(fs.readFileSync(m.file, 'utf8'), m.example) }))
    .filter(m => m.keys.length);

  const onDisk = matches.map(m => ({ pattern: m.pattern, files: [...new Set([...m.tracked, ...m.untracked, ...m.ignored])] }))
    .filter(m => m.files.length && !suppressed.has(m.pattern));
  const packed = options.checkPackaging === false ? [] : shipped(folder, onDisk, [...tracked, ...untracked]);

  const after = await git.checkIgnore(folder, candidates);
  const all = kind => [...new Set([].concat(...matches.map(m => m[kind])))].filter(file => !reincluded(file));
  return {
    added,
    extras,
    missing,
    extra,
    shipped: packed,
    tracked: all('tracked'),
    safe: [...new Set([].concat(...matches.map(m => m.ignored)))],
    exposed: all('untracked').filter(file => !git.isIgnored(after.get(file)))
  };
};

module.exports = { scanFolder, addRules, dropRules, read };
