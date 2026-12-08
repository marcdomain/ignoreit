const git = require('./git');

const split = out => out.split('\0').filter(Boolean);

/**
 * What each ignore rule decides right now, keyed by "source:line" as Git reports it
 * (for example ".gitignore:3"). Each entry lists the paths the rule
 * ignores, tracked files it matches that Git still commits, and paths it keeps with "!".
 * Ignored folders are listed once, ending with "/".
 */
const ruleStats = async root => {
  const [ignored, trackedIgnored, untracked] = await Promise.all([
    git.ignored(root),
    git.git(root, ['ls-files', '-c', '-i', '--exclude-standard', '-z']).then(split),
    git.untracked(root)
  ]);
  const tracked = new Set(trackedIgnored);
  const paths = [...new Set([...ignored, ...trackedIgnored, ...untracked])];
  const rules = await git.checkIgnore(root, paths);
  const stats = new Map();
  rules.forEach((rule, file) => {
    const id = `${rule.source}:${rule.line}`;
    if (!stats.has(id)) stats.set(id, { ignored: [], tracked: [], kept: [] });
    const entry = stats.get(id);
    if (rule.pattern.startsWith('!')) entry.kept.push(file);
    else if (tracked.has(file)) entry.tracked.push(file);
    else entry.ignored.push(file);
  });
  return stats;
};

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "node_modules/", or "2 folders, 3 files". */
const describe = list => {
  if (list.length === 1) return list[0];
  const folders = list.filter(f => f.endsWith('/')).length;
  const files = list.length - folders;
  return [folders && count(folders, 'folder'), files && count(files, 'file')].filter(Boolean).join(', ');
};

module.exports = { ruleStats, describe, count };
