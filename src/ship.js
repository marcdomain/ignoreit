const fs = require('fs');
const path = require('path');
const { compile, rulesOf } = require('./patterns');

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

/** Build tools in this project that pack files from disk, and the ignore file each one reads. */
const targets = folder => {
  const names = fs.readdirSync(folder);
  const list = [];
  if (names.some(n => /^(?:Dockerfile|Containerfile)(?:\..+)?$|\.Dockerfile$|^(?:docker-)?compose(?:\..+)?\.ya?ml$/i.test(n))) {
    list.push({ name: '.dockerignore', tool: 'Docker image', create: true });
  }
  const pkg = json(path.join(folder, 'package.json'));
  if (pkg && !Array.isArray(pkg.files)) {
    // npm only skips .gitignore'd files while there is no .npmignore.
    if (!pkg.private && names.includes('.npmignore')) list.push({ name: '.npmignore', tool: 'npm package', create: false });
    if (pkg.engines && pkg.engines.vscode) list.push({ name: '.vscodeignore', tool: 'VS Code extension', create: true });
  }
  return list;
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
 * Files on your list that a build would still pack, as {name, tool, create, patterns, files}.
 * `matches` is [{pattern, files}] for files on disk.
 */
const shipped = (folder, matches) => {
  const found = [];
  targets(folder).forEach(target => {
    const isOut = excluded(rulesOf(read(path.join(folder, target.name)) || ''), ANCHORED.has(target.name));
    const hits = matches.map(m => ({ pattern: m.pattern, files: m.files.filter(f => !isOut(f.replace(/\/$/, ''))) }))
      .filter(m => m.files.length);
    if (hits.length) {
      found.push({ ...target, patterns: hits.map(h => h.pattern), files: [...new Set([].concat(...hits.map(h => h.files)))] });
    }
  });
  return found;
};

module.exports = { shipped, targets };
