const KEY = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=(.*)$/;

const closes = (text, quote) => {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && quote === '"') i++;
    else if (text[i] === quote) return true;
  }
  return false;
};

/**
 * Variable names in a .env file. Values never leave this function: comments are
 * dropped, and the body of a multi-line value is skipped rather than read as keys.
 * An unterminated quote skips the rest of the file, so a secret is never mistaken for a key.
 */
const parseKeys = content => {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  const keys = new Set();
  for (let i = 0; i < lines.length; i++) {
    const match = KEY.exec(lines[i]);
    if (!match) continue;
    keys.add(match[1]);
    const value = match[2].trim();
    const quote = value[0];
    if (quote === '"' || quote === "'" || quote === '`') {
      let rest = value.slice(1);
      while (!closes(rest, quote) && i < lines.length) rest = lines[++i] || '';
    } else if (value.includes('-----BEGIN') && !value.includes('-----END')) {
      while (i < lines.length && !(lines[i] || '').includes('-----END')) i++;
    }
  }
  return [...keys];
};

/** Commented-out names count as known, so a deliberately disabled line is not re-added. */
const known = example => new Set([...parseKeys(example.replace(/^\s*#\s*/gm, '')), ...parseKeys(example)]);

/** Names in .env that .env.example does not list. */
const undocumented = (envContent, exampleContent) => {
  const have = known(exampleContent);
  return parseKeys(envContent).filter(k => !have.has(k));
};

/** New .env.example content, or null when nothing needs to change. */
const buildExample = (envContent, existing) => {
  const keys = parseKeys(envContent);
  if (existing === null) return keys.length ? keys.map(k => `${k}=`).join('\n') + '\n' : null;
  const missing = undocumented(envContent, existing);
  if (!missing.length) return null;
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  return existing + (existing && !existing.endsWith('\n') ? eol : '') + missing.map(k => `${k}=`).join(eol) + eol;
};

const missingKeys = (envContent, exampleContent) => {
  const have = new Set(parseKeys(envContent));
  return parseKeys(exampleContent).filter(k => !have.has(k));
};

/**
 * .env text with the last NAME=... line replaced by `line` (an `export ` prefix is kept), as
 * {text, old}: old is the replaced line, for undo. Null when the name is not there.
 */
const replaceValue = (text, name, line) => {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const re = new RegExp(`^(\\s*(?:export\\s+)?)${name.replace(/[.-]/g, '\\$&')}\\s*=`);
  let at = -1;
  lines.forEach((l, i) => { if (re.test(l)) at = i; });
  if (at < 0) return null;
  const old = lines[at];
  lines[at] = re.exec(old)[1].trimStart() + line;
  return { text: lines.join(eol), old, at };
};

module.exports = { parseKeys, buildExample, missingKeys, undocumented, replaceValue };
