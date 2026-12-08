const JS = ['javascript', 'typescript', 'javascriptreact', 'typescriptreact', 'vue', 'svelte', 'astro'];
const REFERENCES = {
  python: (n, q) => `os.environ[${q === '"' ? `'${n}'` : `"${n}"`}]`,
  ruby: n => `ENV["${n}"]`,
  go: n => `os.Getenv("${n}")`,
  java: n => `System.getenv("${n}")`,
  kotlin: n => `System.getenv("${n}")`,
  scala: n => `sys.env("${n}")`,
  csharp: n => `Environment.GetEnvironmentVariable("${n}")`,
  php: n => `getenv('${n}')`,
  rust: n => `std::env::var("${n}").unwrap_or_default()`,
  powershell: n => `$env:${n}`,
  perl: n => `$ENV{${n}}`,
  lua: n => `os.getenv("${n}")`,
  r: n => `Sys.getenv("${n}")`,
  elixir: n => `System.get_env("${n}")`,
  dart: n => `Platform.environment['${n}']`
};
JS.forEach(id => { REFERENCES[id] = n => `process.env.${n}`; });
/** Files that read ${NAME} themselves. true: the shell only expands it outside single quotes. */
const INLINE = { yaml: false, dockercompose: false, shellscript: true, makefile: false, properties: false, 'spring-boot-properties': false };

const GENERIC = new Set(['KEY', 'TOKEN', 'VALUE', 'SECRET', 'AUTH', 'AUTHORIZATION', 'HEADERS', 'OPTIONS', 'CONFIG', 'DATA']);
const RULE_NAMES = {
  'AWS access key': 'AWS_ACCESS_KEY_ID',
  'GitHub token': 'GITHUB_TOKEN',
  'GitLab token': 'GITLAB_TOKEN',
  'Slack token': 'SLACK_TOKEN',
  'Stripe live key': 'STRIPE_SECRET_KEY',
  'Google API key': 'GOOGLE_API_KEY',
  'Anthropic API key': 'ANTHROPIC_API_KEY',
  'OpenAI API key': 'OPENAI_API_KEY',
  'npm token': 'NPM_TOKEN'
};
const words = name => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();

const quoteAt = (text, start, end) => {
  for (let i = start - 1; i >= 0; i--) {
    const q = text[i];
    if (`"'\``.includes(q) && text[i - 1] !== '\\') {
      const close = text.indexOf(q, end);
      return close === -1 ? null : { quote: q, open: i, close };
    }
  }
  return null;
};

/** A variable name for the secret, from the name it is assigned to or from its kind. */
const envName = (text, start, rule) => {
  const known = RULE_NAMES[rule];
  const match = /([A-Za-z_$][\w$]*)["']?\]?\s*(?::=|=>|[:=])\s*$/.exec(text.slice(0, start).replace(/["'`][^"'`]*$/, ''));
  const name = match ? words(match[1]) : '';
  const lit = quoteAt(text, start, start);
  const partial = Boolean(lit) && lit.open !== start - 1;
  if (!name || /^[0-9]/.test(name) || (known && (GENERIC.has(name) || partial || name.length < 3))) return known || name.replace(/^(?=[0-9])/, '_') || 'SECRET';
  return name;
};

/**
 * The edit that replaces a secret with a reference to the variable, as {start, end, text}, or null
 * when this language is not supported.
 */
const replacement = (text, start, end, languageId, name) => {
  const lit = quoteAt(text, start, end);
  if (languageId in INLINE) {
    if (lit && lit.quote === "'" && INLINE[languageId]) return { start: lit.open, end: lit.close + 1, text: `"${text.slice(lit.open + 1, start)}\${${name}}${text.slice(end, lit.close)}"` };
    return { start, end, text: `\${${name}}` };
  }
  const ref = REFERENCES[languageId];
  if (!ref || !lit) return null;
  const inner = text.slice(lit.open + 1, lit.close);
  if (lit.open === start - 1 && lit.close === end) return { start: lit.open, end: lit.close + 1, text: ref(name, null) };
  const head = text.slice(lit.open + 1, start);
  const tail = text.slice(end, lit.close);
  if (JS.includes(languageId)) {
    if (lit.quote === '`') return { start, end, text: `\${${ref(name)}}` };
    if (inner.includes('`') || inner.includes('${')) return null;
    return { start: lit.open, end: lit.close + 1, text: `\`${head}\${${ref(name)}}${tail}\`` };
  }
  if (languageId === 'python' && lit.quote !== '`' && !/[{}]/.test(inner) && !/[A-Za-z]$/.test(text.slice(0, lit.open))) {
    return { start: lit.open, end: lit.close + 1, text: `f${lit.quote}${head}{${ref(name, lit.quote)}}${tail}${lit.quote}` };
  }
  return null;
};

/** Python needs `import os` for os.environ. */
const needsImport = (languageId, source) => (languageId === 'python' && !/^\s*import\s+(?:[\w.]+\s*,\s*)*os\b/m.test(source))
  || (languageId === 'dart' && !/^\s*import\s+['"]dart:io['"]/m.test(source));

/** The import line a language needs for its reference. */
const importLine = languageId => (languageId === 'dart' ? "import 'dart:io';\n" : 'import os\n');

/**
 * A NAME=value line that keeps the value exactly, or null when no quoting can. Single quotes are
 * literal everywhere; double quotes expand $ and \\n, so they are only used when neither is present.
 */
const envLine = (name, value) => {
  if (/[\r\n]/.test(value)) return null;
  if (!/[\s#"'`$\\]/.test(value)) return `${name}=${value}`;
  if (!value.includes("'")) return `${name}='${value}'`;
  if (!/["$\\]/.test(value)) return `${name}="${value}"`;
  return null;
};

module.exports = { envName, replacement, needsImport, importLine, envLine };
