const fs = require('fs');
const path = require('path');
const git = require('./git');
const env = require('./env');
const patterns = require('./patterns');
const { shipped } = require('./ship');
const agents = require('./agents');

const read = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const isExtraFile = name => /^\.[\w-]+ignore$/.test(name) && name !== '.gitignore';
const isAiFile = name => /^\.[\w-]+(?:ignore|exclude)$/.test(name) && name !== '.gitignore';

const isClaude = file => file.replace(/\\/g, '/').endsWith(agents.CLAUDE);

/** Appends rules to an ignore file, or deny rules to Claude Code settings, and returns the ones that were new. */
const addRules = (file, rules) => {
  const result = isClaude(file) ? agents.addClaudeRules(read(file), rules) : patterns.appendRules(read(file) || '', rules);
  if (!result) return [];
  if (result.added.length) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, result.content);
  }
  return result.added;
};

const dropRules = (file, rules) => {
  const content = read(file);
  if (content === null) return;
  const next = isClaude(file) ? agents.removeClaudeRules(content, rules) : patterns.removeRules(content, rules);
  if (next === null) return;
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
  (options.aiFiles || []).filter(name => isAiFile(name) || name === agents.CLAUDE).forEach(name => targets.set(name, true));
  // AI tools used in this project, so their agents can't read the files on the list.
  const tools = options.blockAgents === false ? [] : agents.detect(folder, options.tools);
  tools.forEach(tool => targets.set(tool.file, true));
  targets.forEach((create, name) => {
    const file = path.join(folder, name);
    const wanted = present.filter(p => !suppressedExtra.has(`${name}:${p}`));
    if (!wanted.length || (!create && !fs.existsSync(file))) return;
    const ruleOf = name === agents.CLAUDE ? agents.claudeRule : p => patterns.translate(name, p);
    const has = name === agents.CLAUDE
      ? (rules => p => rules.has(ruleOf(p)))(new Set(agents.claudeRules(read(file))))
      : (bare => p => bare.has(p.replace(/^\//, '').replace(/\/$/, '')))(new Set(patterns.rulesOf(read(file) || '').map(r => r.replace(/^\*\*\//, '').replace(/^\//, '').replace(/\/$/, ''))));
    const pending = wanted.filter(p => !has(p));
    const done = new Set(pending.length ? addRules(file, pending.map(ruleOf)) : []);
    pending.forEach(pattern => {
      const rule = ruleOf(pattern);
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
    tools: tools.map(tool => tool.name),
    missing,
    extra,
    shipped: packed,
    tracked: all('tracked'),
    safe: [...new Set([].concat(...matches.map(m => m.ignored)))],
    exposed: all('untracked').filter(file => !git.isIgnored(after.get(file)))
  };
};

module.exports = { scanFolder, addRules, dropRules, read };
