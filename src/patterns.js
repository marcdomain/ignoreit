const micromatch = require('micromatch');

/** Valid settings entries. Braces are expanded because .gitignore does not support them. */
const normalize = patterns => {
  const list = (Array.isArray(patterns) ? patterns : [])
    .filter(p => typeof p === 'string')
    .map(p => p.trim())
    .filter(p => p && !/^[#!]/.test(p) && !/[\r\n]/.test(p) && p !== '/');
  return [...new Set([].concat(...list.map(p => micromatch.braces(p, { expand: true }))))];
};

const escape = text => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const globSource = glob => {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const rest = glob.slice(i);
    const set = /^\[([!^]?)(\]?[^\]]*)\]/.exec(rest);
    if (rest.startsWith('**/') && (i === 0 || glob[i - 1] === '/')) {
      out += '(?:.*/)?';
      i += 2;
    } else if (rest === '**' && glob[i - 1] === '/') {
      out += '.+';
      i++;
    } else if (glob[i] === '*') out += '[^/]*';
    else if (glob[i] === '?') out += '[^/]';
    else if (glob[i] === '\\' && i + 1 < glob.length) out += escape(glob[++i]);
    else if (set) {
      out += `(?!/)[${set[1] ? '^' : ''}${set[2].replace(/[[\]\\^]/g, '\\$&')}]`;
      i += set[0].length - 1;
    } else out += escape(glob[i]);
  }
  return out;
};

/** Regex source with .gitignore semantics. Folder paths end with "/". Also used by the commit guard. */
const toRegex = pattern => {
  const dirOnly = pattern.endsWith('/');
  const body = pattern.replace(/\/$/, '');
  return `${body.includes('/') ? '^' : '(?:^|/)'}${globSource(body.replace(/^\//, ''))}${dirOnly ? '/' : '(?:/|$)'}`;
};

/** Predicate: matches a path, or anything inside a matching folder. */
const compile = pattern => {
  let regex;
  try {
    regex = new RegExp(toRegex(pattern));
  } catch (_) {
    return () => false; // an invalid range such as [z-a] matches nothing
  }
  return file => regex.test(file);
};

/** A rule that matches one literal path from the repository root. */
const literalRule = (relative, isDir) =>
  '/' + relative.replace(/[\\*?[\]]/g, '\\$&').replace(/ +$/, s => '\\ '.repeat(s.length)) + (isDir ? '/' : '');

const typeRule = name => {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? '*' + name.slice(dot).replace(/[\\*?[\]]/g, '\\$&') : null;
};

const cleanLine = line => line.replace(/\r$/, '').replace(/(?<!\\)[ \t]+$/, '');
const rulesOf = content => content.split('\n').map(cleanLine).filter(l => l && !l.startsWith('#'));

const appendRules = (content, rules) => {
  const existing = new Set(rulesOf(content));
  const added = [...new Set(rules)].filter(r => !existing.has(r));
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const gap = content && !content.endsWith('\n') ? eol : '';
  return { added, content: added.length ? content + gap + added.join(eol) + eol : content };
};

/** Removes the last occurrence of each rule, leaving every other line alone. */
const removeRules = (content, rules) => {
  const lines = content.split('\n');
  rules.forEach(rule => {
    const index = lines.map(cleanLine).lastIndexOf(rule);
    if (index !== -1) lines.splice(index, 1);
  });
  return lines.join('\n');
};

/**
 * Drops rules that cannot affect the result. Duplicates keep their LAST occurrence, since the
 * last match wins. Coverage checks only run when the file has no "!" rules.
 */
const cleanup = content => {
  const lines = content.split('\n');
  const rules = lines.map(cleanLine);
  const isRule = r => r && !r.startsWith('#');
  const negated = rules.some(r => r.startsWith('!'));
  const all = new Set(rules.filter(isRule));
  const simpleGlobs = [...all].filter(r => /^\*\.[\w.-]+$/.test(r));
  const removed = [];
  const kept = lines.filter((_, i) => {
    const rule = rules[i];
    if (!isRule(rule)) return true;
    let drop = rules.indexOf(rule, i + 1) !== -1;
    if (!drop && !negated) {
      drop = rule.endsWith('/') && all.has(rule.slice(0, -1));
      if (!drop && /^[\w.-]+$/.test(rule)) drop = simpleGlobs.some(g => rule.endsWith(g.slice(1)));
    }
    if (drop) removed.push(rule);
    return !drop;
  });
  return { removed, content: kept.join('\n') };
};

/** .dockerignore and .vscodeignore rules are relative to their root, unlike .gitignore. */
const translate = (file, rule) => {
  if (file !== '.dockerignore' && file !== '.vscodeignore') return rule;
  const body = rule.replace(/\/$/, '');
  return body.includes('/') ? body.replace(/^\//, '') : `**/${body}`;
};

module.exports = { normalize, compile, toRegex, literalRule, typeRule, rulesOf, appendRules, removeRules, cleanup, translate };
