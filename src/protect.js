const { isEnvFile } = require('./mask');
const { compile } = require('./patterns');

/** Files opened in the protected view. package.json has them as one pattern, so no file matches the view twice. */
const PROTECTED = ['.env', '.env.*', '*.env', '.envrc', 'credentials', '*.credentials', '.npmrc', '.pypirc', '.netrc',
  '.pgpass', '.git-credentials', '*.tfvars', 'secrets.*', '*.secret', '*.secrets', '*.properties', '*.pem'];

const matchers = PROTECTED.map(p => compile(p));
const isProtected = file => {
  const name = file.replace(/\\/g, '/').split('/').pop();
  return matchers.some(test => test(name));
};

const VARIABLE = /^(\s*(?:export\s+)?)([A-Za-z_][\w.-]*)\s*=/;

/** Rows with every hidden range taken out: parts are {text} or {hidden: "line:start", secret}; name is set for .env NAME= lines. */
const rows = (text, ranges, file) => {
  const env = isEnvFile(file);
  const byLine = new Map();
  ranges.forEach(r => byLine.set(r.line, [...(byLine.get(r.line) || []), r]));
  return text.split(/\r?\n/).map((content, line) => {
    const parts = [];
    let at = 0;
    (byLine.get(line) || []).sort((a, b) => a.start - b.start).forEach(r => {
      if (r.start > at) parts.push({ text: content.slice(at, r.start) });
      parts.push({ hidden: `${line}:${r.start}`, secret: r.secret });
      at = r.end;
    });
    if (at < content.length) parts.push({ text: content.slice(at) });
    const m = env ? VARIABLE.exec(content) : null;
    return { line, parts, name: m ? m[2] : null };
  });
};

/** The last line of an entry, for a quoted value over several lines. */
const entryEnd = (lines, line) => {
  const value = lines[line].replace(VARIABLE, '').trim();
  const quote = /^["'`]/.test(value) ? value[0] : null;
  if (!quote || (value.length > 1 && value.endsWith(quote))) return line;
  for (let i = line + 1; i < lines.length; i++) if (lines[i].includes(quote)) return i;
  return line;
};

module.exports = { PROTECTED, isProtected, rows, entryEnd };
