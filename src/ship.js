const fs = require('fs');
const path = require('path');
const { compile, rulesOf, translate, literalRule } = require('./patterns');

const read = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const json = file => {
  try {
    return JSON.parse(read(file) || 'null');
  } catch (_) {
    return null;
  }
};

/** Ignore files read relative to their own folder, where a bare name only matches at the root. */
const ANCHORED = new Set(['.dockerignore', '.vscodeignore']);
const DOCKERFILE = /^(?:Dockerfile|Containerfile)(?:\..+)?$|\.Dockerfile$/i;
const COMPOSE = /^(?:docker-)?compose(?:\..+)?\.ya?ml$/i;
const SKIP = /(?:^|\/)(?:node_modules|vendor|\.git)\//;
const MAX_DEPTH = 4;

const docker = { name: '.dockerignore', tool: 'Docker image', create: true };

/** Build contexts named in a compose file, relative to the project. Contexts outside it are skipped. */
const composeContexts = (folder, file) => {
  const dir = path.posix.dirname(file);
  const text = read(path.join(folder, file)) || '';
  const found = [];
  const re = /^[ \t-]*(?:build|context):[ \t]*["']?([^\s"'#]+)["']?[ \t]*(?:#.*)?$/gm;
  let m;
  while ((m = re.exec(text))) {
    if (/^[a-z]+:\/\//i.test(m[1]) || m[1].startsWith('$')) continue;
    const context = path.posix.normalize(path.posix.join(dir, m[1])).replace(/\/$/, '');
    if (context !== '..' && !context.startsWith('../')) found.push(context === '' ? '.' : context);
  }
  return found;
};

/** npm and VS Code extension packages in one folder. */
const packages = (folder, dir) => {
  const at = path.join(folder, dir);
  const pkg = json(path.join(at, 'package.json'));
  if (!pkg || Array.isArray(pkg.files)) return [];
  const list = [];
  // npm only skips .gitignore'd files while there is no .npmignore.
  if (!pkg.private && fs.existsSync(path.join(at, '.npmignore'))) list.push({ name: '.npmignore', tool: 'npm package', create: false });
  if (pkg.engines && pkg.engines.vscode) list.push({ name: '.vscodeignore', tool: 'VS Code extension', create: true });
  return list;
};

/**
 * Build tools that pack files from disk, with the folder they pack from and the ignore file each
 * one reads. `files` are project files, used to find builds in subfolders.
 */
const targets = (folder, files = []) => {
  const names = fs.readdirSync(folder);
  const found = new Map();
  const add = (dir, target) => found.set(`${dir}|${target.name}`, { ...target, dir: dir === '.' ? '' : dir });
  if (names.some(n => DOCKERFILE.test(n))) add('.', docker);
  packages(folder, '.').forEach(t => add('.', t));
  const deep = files.filter(f => !SKIP.test(f) && f.split('/').length <= MAX_DEPTH);
  deep.forEach(file => {
    const base = path.posix.basename(file);
    const dir = path.posix.dirname(file);
    if (COMPOSE.test(base)) composeContexts(folder, file).forEach(c => fs.existsSync(path.join(folder, c)) && add(c, docker));
    else if (dir !== '.' && DOCKERFILE.test(base)) add(dir, docker);
    else if (dir !== '.' && base === 'package.json') packages(folder, dir).forEach(t => add(dir, t));
  });
  // A root compose file without a build context still means a Docker project.
  if (names.some(n => COMPOSE.test(n)) && ![...found.values()].some(t => t.name === docker.name)) add('.', docker);
  return [...found.values()].map(t => ({ ...t, name: t.dir ? `${t.dir}/${t.name}` : t.name }));
};

/** Last matching rule wins, and "!" re-includes. */
const excluded = (rules, anchored) => {
  const tests = rules.map(rule => {
    const negate = rule.startsWith('!');
    let body = negate ? rule.slice(1) : rule;
    if (anchored && !body.startsWith('**/')) body = '/' + body.replace(/^\//, '');
    return { negate, test: compile(body) };
  });
  return file => tests.reduce((out, t) => (t.test(file) ? !t.negate : out), false);
};

/**
 * Files on your list that a build would still pack, as {name, tool, create, dir, patterns, files, rules}.
 * `matches` is [{pattern, files}] for files on disk. `rules` maps each pattern to the lines to add.
 */
const shipped = (folder, matches, files = []) => {
  const found = [];
  targets(folder, files).forEach(target => {
    const kind = path.posix.basename(target.name);
    const isOut = excluded(rulesOf(read(path.join(folder, target.name)) || ''), ANCHORED.has(kind));
    const prefix = target.dir ? `${target.dir}/` : '';
    const hits = matches.map(m => ({
      pattern: m.pattern,
      files: m.files.filter(f => f.startsWith(prefix) && !isOut(f.slice(prefix.length).replace(/\/$/, '')))
    })).filter(m => m.files.length);
    if (!hits.length) return;
    const rules = {};
    hits.forEach(h => {
      const body = h.pattern.replace(/^\//, '').replace(/\/$/, '');
      // A path rule from the project root means nothing inside a subfolder, so name the files instead.
      rules[h.pattern] = !prefix || !body.includes('/')
        ? [translate(kind, h.pattern)]
        : h.files.map(f => translate(kind, literalRule(f.slice(prefix.length).replace(/\/$/, ''), f.endsWith('/'))));
    });
    found.push({ ...target, patterns: hits.map(h => h.pattern), files: [...new Set([].concat(...hits.map(h => h.files)))], rules });
  });
  return found;
};

module.exports = { shipped, targets };
