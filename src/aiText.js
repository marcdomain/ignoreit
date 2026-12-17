/**
 * Prompts for the AI features, and the redaction every prompt goes through. Nothing here needs VS Code,
 * so the rule "no secret value is ever sent" can be tested directly.
 */
const { looksRandom } = require('./secrets');
const { hiddenRanges } = require('./mask');

/** Long random-looking tokens anywhere in text, as a safety net after the scanners. */
const TOKEN = /[A-Za-z0-9+/_=-]{16,}/g;

/**
 * Replaces everything that could be a secret with a placeholder: every hidden value (as on screen, with
 * .env-style files hiding all values), every key the scanner knows, random-looking strings, and any
 * other long token that looks random.
 */
const redactRanges = (text, file = 'prompt.txt') => {
  const lines = String(text).split(/\r?\n/);
  // As hidden on screen for this file, plus values named like a secret (password: ...) in any file.
  // hiddenRanges includes every key the scanner finds.
  const found = [file, 'redact.yml'].map(name => hiddenRanges(lines.join('\n'), name, { loose: true }));
  lines.forEach((content, line) => {
    for (const m of content.matchAll(TOKEN)) {
      const token = m[0];
      if (looksRandom(token) || (token.length >= 20 && /\d/.test(token) && /[A-Z]/.test(token) && /[a-z]/.test(token))) {
        found.push([{ line, start: m.index, end: m.index + token.length }]);
      }
    }
  });
  const ranges = [];
  [].concat(...found).sort((a, b) => a.line - b.line || a.start - b.start).forEach(r => {
    const last = ranges[ranges.length - 1];
    if (last && last.line === r.line && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else ranges.push({ line: r.line, start: r.start, end: r.end });
  });
  return ranges;
};

/**
 * Replaces everything that could be a secret with <hidden>: every hidden value (as on screen, with
 * .env-style files hiding all values), every key the scanner knows, random-looking strings, and any
 * other long token that looks random. `from` and `to` ({line, character}) keep only part of the text.
 */
const redact = (text, file = 'prompt.txt', from = null, to = null) => {
  const lines = String(text).split(/\r?\n/);
  const ranges = redactRanges(text, file);
  const first = from ? from.line : 0;
  const last = to ? to.line : lines.length - 1;
  const out = [];
  for (let line = first; line <= last; line++) {
    const begin = line === first && from ? from.character : 0;
    const finish = line === last && to ? to.character : lines[line].length;
    let piece = '';
    let at = begin;
    ranges.filter(r => r.line === line && r.end > begin && r.start < finish).forEach(r => {
      piece += `${lines[line].slice(at, Math.max(at, r.start))}<hidden>`;
      at = r.end;
    });
    out.push(piece + lines[line].slice(Math.min(at, finish), finish));
  }
  return out.join('\n');
};

/** The shape of a value without any of its characters, such as "32 characters: lowercase letters, digits". */
const shape = value => {
  const kinds = [[/[a-z]/, 'lowercase letters'], [/[A-Z]/, 'uppercase letters'], [/\d/, 'digits'], [/[^A-Za-z0-9]/, 'symbols']]
    .filter(([test]) => test.test(value)).map(([, name]) => name);
  return `${value.length} characters: ${kinds.join(', ')}`;
};

const JSON_ONLY = 'Reply with JSON only, no other text.';

/** Asks whether a random-looking value is a secret, from its line with the value removed. */
const secretPrompt = ({ line, start, end, file, language }) => {
  const value = line.slice(start, end);
  const context = redact(`${line.slice(0, start)}<VALUE>${line.slice(end)}`, file);
  return [
    'You help a developer decide whether a string in their code is a secret (an API key, token, password or signing key) or harmless (an id, hash, test data, a public value).',
    `File: ${file} (${language})`,
    `Line, with the value replaced by <VALUE>: ${context.trim()}`,
    `The value itself is not shown. Its shape: ${shape(value)}.`,
    'Judge from the variable name, the file and the surrounding code.',
    `${JSON_ONLY} Format: {"secret": true or false, "confidence": "high" | "medium" | "low", "reason": "one short sentence"}`
  ].join('\n');
};

/** Asks for one-line descriptions of .env variable names. Only the names are sent. */
const examplePrompt = (names, project) => [
  'Write a short comment for each environment variable below, for a .env.example file that teammates read.',
  'Say what the value is and, when you can tell, where to get it (for example "Stripe secret key, from Dashboard > Developers > API keys").',
  'At most 12 words each. Never invent a value.',
  project ? `The project uses: ${project}` : '',
  `Variables: ${names.join(', ')}`,
  `${JSON_ONLY} Format: {"NAME": "comment", ...}`
].filter(Boolean).join('\n');

/** Asks which untracked files should be ignored. Only paths are sent. */
const ignorePrompt = (files, rules) => [
  'These files in a Git repository are not committed yet and not ignored. Suggest .gitignore rules for the ones that should not be committed:',
  'build output, dependencies, caches, logs, local databases, editor and OS files, large generated files, and files that hold secrets or personal settings.',
  'Do not suggest rules for source code, docs, lock files or config that a team shares. Prefer one folder or *.ext rule over many file rules.',
  rules.length ? `The .gitignore already has: ${rules.join(', ')}` : 'There is no .gitignore yet.',
  `Files:\n${files.join('\n')}`,
  `${JSON_ONLY} Format: [{"rule": ".gitignore rule", "reason": "a few words"}]. Use [] when nothing should be ignored.`
].join('\n');

/** Asks for steps after a key of a given kind was committed. The value and file contents are not sent. */
const leakPrompt = ({ rule, site, pushed }) => [
  `A ${rule}${site ? ` issued by ${site}` : ''} was committed to a Git repository${pushed ? ' and pushed' : ''}.`,
  'List the steps to take now, most urgent first, in plain words for a developer: how to revoke or rotate it at the provider,',
  'how to check whether it was used, how to remove it from the code going forward, and whether rewriting Git history is worth it.',
  'Be specific to this provider. Use short numbered steps, at most 8. Markdown only, no introduction.'
].join('\n');

/** The first JSON object or array in a reply, or null. */
const parseJson = text => {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = (fenced ? fenced[1] : text).trim();
  // Whichever comes first, so an array of objects is read as the array.
  const kinds = [['{', '}'], ['[', ']']].sort((a, b) => (body.indexOf(a[0]) + 1 || Infinity) - (body.indexOf(b[0]) + 1 || Infinity));
  for (const [open, close] of kinds) {
    const from = body.indexOf(open);
    const to = body.lastIndexOf(close);
    if (from < 0 || to <= from) continue;
    try {
      return JSON.parse(body.slice(from, to + 1));
    } catch (_) { /* try the other kind */ }
  }
  return null;
};

/** Valid .gitignore suggestions from a reply: no negations, no rules already present, no duplicates. */
const ignoreSuggestions = (reply, existing) => {
  const have = new Set(existing);
  const list = Array.isArray(reply) ? reply : [];
  const seen = new Set();
  return list
    .filter(s => s && typeof s.rule === 'string')
    .map(s => ({ rule: s.rule.trim(), reason: typeof s.reason === 'string' ? s.reason.trim() : '' }))
    .filter(s => s.rule && !s.rule.startsWith('!') && !s.rule.startsWith('#') && !/\s/.test(s.rule) && !have.has(s.rule) && !seen.has(s.rule) && seen.add(s.rule));
};

/** .env.example text with a comment above each named line that has none. */
const addComments = (text, comments) => {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const out = [];
  lines.forEach((line, i) => {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    const comment = m && typeof comments[m[1]] === 'string' ? comments[m[1]].replace(/[\r\n]+/g, ' ').trim() : '';
    const before = out.length ? out[out.length - 1] : '';
    if (comment && !/^\s*#/.test(i ? lines[i - 1] : '') && !/^\s*#/.test(before)) out.push(`# ${redact(comment)}`);
    out.push(line);
  });
  return out.join(eol);
};

module.exports = { redact, redactRanges, shape, secretPrompt, examplePrompt, ignorePrompt, leakPrompt, parseJson, ignoreSuggestions, addComments };
