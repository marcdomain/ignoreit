const { scanText, kubeSecretValues } = require('./secrets');
const { compile } = require('./patterns');

const MAX_SIZE = 1024 * 1024;
const ASSIGN = /^(\s*(?:-\s+)?(?:export\s+)?["']?[\w.-]+["']?\s*[=:]\s*)(\S.*?)\s*,?\s*$/;

/** Credential files where every value is hidden, matched like .gitignore rules. */
const DEFAULT_FILES = ['credentials', '*.credentials', '.npmrc', '.pypirc', '.netrc', '.pgpass', '.git-credentials',
  '*.tfvars', 'secrets.*', '*.secret', '*.secrets', '*.properties'];

/** Config files, where a value named like a secret is hidden even without quotes. */
const CONFIG = /\.(?:ya?ml|toml|ini|cfg|conf|properties|json|jsonc|tfvars|env|xml|plist)$|(?:^|\/)[^./]+$/i;

const SECRET_WORDS = new Set(['password', 'passwd', 'pwd', 'passphrase', 'secret', 'secrets', 'token', 'apikey', 'credential', 'credentials']);
const SECRET_PAIRS = new Set(['api key', 'access key', 'private key', 'secret key', 'client secret', 'auth token', 'master key', 'signing key']);
const DESCRIBES = new Set(['file', 'path', 'url', 'uri', 'name', 'id', 'length', 'len', 'type', 'policy', 'expiry', 'expires', 'ttl',
  'endpoint', 'header', 'field', 'enabled', 'required', 'count', 'prefix', 'format', 'limit', 'version', 'env', 'var']);

/**
 * True for names that hold a secret, such as DB_PASSWORD, client_secret or apiKey, and false for names
 * that describe one, such as password_file, token_url, max_tokens or secret_name.
 */
const isSecretName = key => {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (!words.length || DESCRIBES.has(words[words.length - 1]) || /^(?:max|min|num)$/.test(words[0])) return false;
  return words.some((w, i) => SECRET_WORDS.has(w) || SECRET_PAIRS.has(`${w} ${words[i + 1]}`));
};

/** References and placeholders, not secrets. */
const REFERENCE = /^(?:\$\{|\$\(|\{\{|%\(|<|process\.env|os\.environ|env\(|true$|false$|null$|none$|\[\]$|\{\}$|[[{|>]$)/i;

/** user:password@ in URLs such as postgres://admin:pa55word@db/app. */
const URL_PASSWORD = /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"`]+:([^\s@/'"`]+)@/gi;

/** Files made of NAME=value lines, such as .env, .env.local, prod.env and .envrc. */
const isEnvFile = file => {
  const name = file.split(/[\\/]/).pop().toLowerCase();
  return /^\.env(?:\..+)?$/.test(name) || /\.env$/.test(name) || name === '.envrc';
};

/** True when a quoted value does not close on its own line. */
const opensQuote = value => {
  const quote = value[0];
  if (!`"'\``.includes(quote)) return null;
  for (let i = 1; i < value.length; i++) {
    if (value[i] === '\\' && quote !== "'") i++;
    else if (value[i] === quote) return null;
  }
  return quote;
};

const keyOf = prefix => prefix.replace(/^\s*(?:-\s+)?(?:export\s+)?["']?/, '').replace(/["']?\s*[=:]\s*$/, '');

/**
 * Ranges to hide on screen, as {line, start, end, secret}:
 * - every value in .env files and in credential files (`files`, .gitignore-style patterns),
 * - values named like a secret in config files, such as `password: hunter2` in YAML,
 * - passwords inside URLs, private key bodies, and anything the secret scanner recognises.
 * `secret` is true for what the scanner recognises.
 */
const hiddenRanges = (text, file, { files = DEFAULT_FILES, loose = false, dismissed = [] } = {}) => {
  if (text.length > MAX_SIZE || text.includes('\0')) return [];
  const path = file.replace(/\\/g, '/').replace(/^\/+/, '');
  const lines = text.split(/\r?\n/);
  const ranges = [];
  const add = (line, start, end, secret = false) => ranges.push({ line, start, end, secret });
  const whole = line => add(line, lines[line].length - lines[line].trimStart().length, lines[line].trimEnd().length);
  const allValues = isEnvFile(path) || files.some(pattern => compile(pattern)(path));
  const config = allValues || CONFIG.test(path);

  let open = null;
  lines.forEach((content, line) => {
    if (open) {
      whole(line);
      if (content.includes(open)) open = null;
      return;
    }
    // .npmrc auth lines start with // too: //registry.npmjs.org/:_authToken=value.
    const npmAuth = /^(\s*\/\/[^\s=]+=)(\S.*?)\s*$/.exec(content);
    if (npmAuth) {
      if (allValues || /_auth|token|password/i.test(npmAuth[1])) add(line, npmAuth[1].length, npmAuth[1].length + npmAuth[2].length);
      return;
    }
    if (/^\s*(?:#|;|\/\/|$)/.test(content) || /^\s*\[[^\]]*\]\s*$/.test(content)) return;
    const match = ASSIGN.exec(content);
    if (match) {
      const value = match[2];
      const named = isSecretName(keyOf(match[1]));
      if (allValues ? !/^[[{|>]$/.test(value) : config && named && !REFERENCE.test(value)) {
        add(line, match[1].length, match[1].length + value.length);
        open = opensQuote(value);
      }
      return;
    }
    if (!allValues || /^\s*(?:-\s+)?(?:export\s+)?["']?[\w.-]+["']?\s*[=:]\s*$/.test(content)) return; // a name with no value
    // .netrc: "machine host login me password secret"
    const netrc = [...content.matchAll(/\b(?:password|login|account)\s+(\S+)/g)];
    if (netrc.length) netrc.forEach(m => add(line, m.index + m[0].length - m[1].length, m.index + m[0].length));
    else if (!/^\s*(?:machine|default)\s+\S+\s*$/.test(content)) whole(line); // .pgpass, .git-credentials
  });

  // Every value in a Kubernetes Secret, under data: (base64) and stringData:.
  kubeSecretValues(lines).forEach(v => add(v.line, v.start, v.end));

  let inKey = false;
  lines.forEach((content, line) => {
    if (/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY/.test(content)) inKey = true;
    else if (/-----END (?:[A-Z]+ )*PRIVATE KEY/.test(content)) inKey = false;
    else if (inKey && content.trim()) whole(line);
    for (const m of content.matchAll(URL_PASSWORD)) {
      const end = m.index + m[0].length - 1;
      add(line, end - m[1].length, end);
    }
  });

  // Only the password in a database URL is hidden, above, so the rest of it stays readable.
  // A random-looking string marked "not a secret" is shown again. Known key formats stay hidden.
  const skip = new Set(dismissed);
  scanText(text, [], { loose, file: path }).filter(f => f.rule !== 'private key' && !f.url && !(f.loose && skip.has(f.hash))).forEach(f => add(f.line, f.start, f.end, true));

  // Merge overlaps so each hidden stretch shows one set of dots.
  const sorted = ranges.filter(r => r.end > r.start).sort((a, b) => a.line - b.line || a.start - b.start);
  const merged = [];
  sorted.forEach(r => {
    const last = merged[merged.length - 1];
    if (last && last.line === r.line && r.start <= last.end) {
      last.end = Math.max(last.end, r.end);
      last.secret = last.secret || r.secret;
    } else merged.push({ ...r });
  });
  return merged;
};

module.exports = { hiddenRanges, isEnvFile, isSecretName, DEFAULT_FILES };
