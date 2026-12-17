// Copied into .git/ignoreit for the commit guard, so this file must not have dependencies.
const { createHash } = require('crypto');

const RULES = [
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/g],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}/g],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{20,}/g],
  ['Stripe live key', /\b[sr]k_live_[A-Za-z0-9]{20,}/g],
  ['Google API key', /\bAIza[A-Za-z0-9_-]{35}/g],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ['OpenAI API key', /\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{20,}/g],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/g]
];
const GENERIC = /(?:password|passwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|token)["']?\s*(?:=|:)\s*["']([^"'\s]{20,200})["']/gi;

const entropy = text => {
  const counts = {};
  for (const c of text) counts[c] = (counts[c] || 0) + 1;
  return Object.values(counts).reduce((sum, n) => sum - (n / text.length) * Math.log2(n / text.length), 0);
};

const hash = text => createHash('sha256').update(text).digest('hex');

/** A quoted value assigned to a name: name = "value", name: 'value', "name": "value". */
const ASSIGNED = /([A-Za-z_$][\w$.-]*)["']?\s*(?::=|=|:)\s*(["'`])([A-Za-z0-9+/_=-]{20,200})\2/g;
/** Names that hold random-looking values that are not secrets. */
const NOT_SECRET = /(?:hash|sha\d*|md5|checksum|integrity|uuid|guid|nonce|etag|digest|fingerprint|commit|version|revision|id|ids|class(?:name)?|path|url|uri|file|filename|name|selector|regex|pattern|placeholder|example|sample|test|mock|fake|dummy|icon|image|img|data|font|style|color|content|chars|charset|alphabet|key_?id|public_?key|pub_?key\d*|publishable_?key)$/i;
/** Files full of random-looking values that are not secrets. */
const NOISY = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.ya?ml|composer\.lock|Gemfile\.lock|Cargo\.lock|poetry\.lock|go\.sum)$|\.(?:min\.js|map|svg|snap|lock)$/i;

/**
 * True for a value that looks like a generated key or password: mixed case, digits spread through it,
 * and no long words. Identifiers, hashes, base64 data and placeholders usually fail one of these.
 */
const looksRandom = value => {
  const digits = (value.match(/\d/g) || []).length;
  const upper = (value.match(/[A-Z]/g) || []).length;
  const lower = (value.match(/[a-z]/g) || []).length;
  if (digits < 1 || upper < 2 || lower < 2 || /^\d+$|\d{6,}$/.test(value)) return false;
  // PascalCase names such as CreateOAuth2TokenRequestBody are mostly capitalised words.
  const words = (value.match(/[A-Z][a-z]{2,}/g) || []).join('').length;
  if (words >= value.length * 0.6) return false;
  // Alphabets such as "0123456789abcdefABCDEF" have runs like abcd or 0123, which random values rarely do.
  if ([...value].some((c, i) => i > 2 && [1, 2, 3].every(k => value.charCodeAt(i - k + 1) - value.charCodeAt(i - k) === 1))) return false;
  if (/^(?:sha\d+|md5)-/i.test(value) || /[a-z]{8,}|[A-Z]{8,}/.test(value) || /(.)\1{3}/.test(value)) return false;
  if (/^[A-Za-z]+(?:[-_][A-Za-z0-9]+)+$/.test(value)) return false; // words joined by - or _
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(value) && value.length % 4 === 0) {
    // Base64 that decodes to readable text is encoded data, not a key.
    const decoded = Buffer.from(value, 'base64').toString('latin1');
    if ((decoded.match(/[\x20-\x7e]/g) || []).length >= decoded.length * 0.95) return false;
  }
  // Short values can't reach the entropy of long ones, so the bar scales with length.
  return entropy(value) >= Math.min(4, Math.log2(value.length) - 0.75);
};

/**
 * Findings as {rule, line, start, end, hash}. The secret itself is never returned.
 * `loose` also flags random-looking strings with no known format, marked `loose: true`. Only the editor
 * uses them: they would block commits too often to be used by the commit guard.
 */
const scanText = (text, dismissed = [], { loose = false, file = '' } = {}) => {
  const skip = new Set(dismissed);
  const findings = [];
  text.split(/\r?\n/).forEach((content, line) => {
    if (content.length > 5000 || content.includes('ignoreit:allow')) return;
    const add = (rule, start, value, isLoose) => {
      // Every private key shares the same header, so dismissing one must not hide them all.
      const id = rule === 'private key' ? null : hash(value);
      if (skip.has(id) || findings.some(f => f.line === line && start < f.end && f.start < start + value.length)) return;
      findings.push({ rule, line, start, end: start + value.length, hash: id, ...(isLoose ? { loose: true } : {}) });
    };
    RULES.forEach(([rule, regex]) => {
      for (const m of content.matchAll(regex)) add(rule, m.index, m[0]);
    });
    for (const m of content.matchAll(GENERIC)) {
      const value = m[1];
      if (/^(?:\$\{|\{\{|<|%|process\.env|https?:)/.test(value) || !/\d/.test(value) || entropy(value) < 3.5) continue;
      add('hard-coded secret', m.index + m[0].lastIndexOf(value), value);
    }
    // Comments and public keys are left out: both are often random and rarely secret.
    if (!loose || NOISY.test(file) || /^\s*(?:\/\/|#|\*|\/\*|<!--)/.test(content) || /public|pubkey/i.test(content)) return;
    for (const m of content.matchAll(ASSIGNED)) {
      const [, name, , value] = m;
      if (NOT_SECRET.test(name.split('.').pop()) || !looksRandom(value)) continue;
      add('random string', m.index + m[0].lastIndexOf(value), value, true);
    }
  });
  return findings;
};

const isSecretFile = file => {
  const name = file.split('/').pop().toLowerCase();
  if (/^\.env(?:\..+)?$/.test(name)) return !/\.(?:example|sample|template|dist|defaults)$/.test(name);
  return /^id_(?:rsa|dsa|ecdsa|ed25519)$/.test(name) || /\.(?:p12|pfx|jks|keystore)$/.test(name);
};

module.exports = { scanText, isSecretFile, entropy, looksRandom };
