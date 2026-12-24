// Copied into .git/ignoreit for the commit guard, so this file must not have dependencies.
const { createHash } = require('crypto');

/** Raise this when the checks change, so Git history is read again with the new ones. */
const RULES_VERSION = 2;

/** [name, pattern, check]. The check is for patterns that also match harmless text. */
const ESTABLISHED = [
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
/** Added in 7.10.7. Tried after the ones above, and inside a quoted secret they only give it a better name. */
const RECENT = [
  ['GitLab token', /\bgl(?:rt|dt|ft|ptt|cbt|soat|agent)-[A-Za-z0-9_-]{20,}/g],
  ['Slack token', /\b(?:xoxe[.-][A-Za-z0-9.-]{20,}|xapp-\d-[A-Z0-9]+-\d+-[a-f0-9]{20,})/g],
  ['OpenAI API key', /\bsk-(?:admin-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20})/g],
  ['Slack webhook', /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9_+/-]{40,}/g],
  ['Discord webhook', /https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{60,}/g],
  ['Stripe webhook secret', /\bwhsec_[A-Za-z0-9+/]{32,}/g],
  ['SendGrid API key', /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g],
  ['Twilio API key', /\bSK[0-9a-f]{32}\b/g],
  ['Hugging Face token', /\bhf_[A-Za-z0-9]{34,}\b/g],
  ['PyPI token', /\bpypi-Ag[A-Za-z0-9_-]{50,}/g],
  ['DigitalOcean token', /\bdo[opr]_v1_[a-f0-9]{64}\b/g],
  ['Docker Hub token', /\bdckr_(?:pat|oat)_[A-Za-z0-9_-]{27,}/g],
  ['Shopify token', /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g],
  ['Vault token', /\bhv[sb]\.(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}/g],
  ['Terraform Cloud token', /\b[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9_-]{60,}/g],
  ['Atlassian token', /\bATATT3[A-Za-z0-9_=-]{50,}/g],
  ['Linear API key', /\blin_(?:api|oauth)_[A-Za-z0-9]{40,}/g],
  ['Groq API key', /\bgsk_[A-Za-z0-9]{50,}/g],
  ['xAI API key', /\bxai-[A-Za-z0-9]{70,}/g],
  ['Databricks token', /\bdapi[0-9a-f]{32}\b/g],
  ['Supabase secret key', /\bsb_secret_[A-Za-z0-9_-]{20,}/g],
  ['Grafana token', /\bgl(?:sa_[A-Za-z0-9]{32}_[a-f0-9]{8}|c_[A-Za-z0-9+/=]{50,})/g],
  ['Telegram bot token', /\b\d{8,10}:AA[A-Za-z0-9_-]{33}(?![A-Za-z0-9_-])/g],
  ['Azure storage key', /\bAccountKey=[A-Za-z0-9+/]{86}==/g],
  ['database URL with a password', /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|clickhouse|cockroachdb)(?:\+\w+)?:\/\/[^\s:/@'"`<>]{0,100}:([^\s@/'"`<>]{6,200})@([\w.-]{1,250})[^\s'"`<>]*/g,
    ([, password, host]) => realHost(host) && realPassword(password)]
];
const DATABASE = 'database URL with a password';
const RULES = [...ESTABLISHED, ...RECENT];
const GENERIC = /(?:password|passwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|token)["']?\s*(?:=|:)\s*["']([^"'\s]{20,200})["']/gi;


/** Placeholders and references that stand in for a password, such as ${DB_PASS}, changeme or your-password. */
const STAND_IN = /[${}*%]|^(?:postgres|mysql|mongo|root|admin|guest|redis|rabbitmq|qwerty)|pass(?:word|wd)?$|^pass|secret|change|example|sample|dummy|placeholder|your|xxx|\.\.\.|^(.)\1+$/i;
const realPassword = value => !STAND_IN.test(value) && /\d/.test(value) && /[a-z]/i.test(value);
/** A server others can reach. Databases on this computer or in a Compose network have throwaway passwords. */
const realHost = host => /\./.test(host) && !/^(?:127\.|0\.0\.0\.0|10\.|192\.168\.)|(?:^|\.)(?:localhost|local|internal|test|invalid|example(?:\.\w+)?)$/i.test(host);

/** Files made of settings, where a password often has no quotes. */
const CONFIG = /\.(?:ya?ml|properties|ini|cfg|conf|toml|env)$|(?:^|\/)(?:\.env[^/]*|Dockerfile[^/]*|[^/]*\.Dockerfile|\.npmrc|\.pypirc)$/i;
/** name: value or NAME=value on its own line, where the name says the value is secret. */
const SETTING = /^(\s*(?:-\s+)?(?:export\s+|ENV\s+|ARG\s+)?["']?(?:[\w.-]*[_.-])?(?:[a-z\d]*(?:password|passwd|secret|token|api[_-]?key)|(?:access|secret|private|auth|master|signing)[_-]?key|passphrase|pwd|pass)["']?\s*[=:]\s*)(\S+)\s*(?:#.*)?$/i;
/** .npmrc: //registry.npmjs.org/:_authToken=value */
const NPMRC = /^(\s*(?:\/\/[^\s=]+:)?_(?:authToken|auth|password)\s*=\s*)(\S+)\s*$/;
const AWS_SECRET = /aws_?secret_?access_?key["']?\s*[=:]\s*["']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/gi;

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

/** True for an unquoted setting that looks generated: letters in both cases with digits, or a long hex key. */
const looksGenerated = value => {
  if (value.length < 12 || value.length > 200 || /^[${}<%!*&[@|>(]|^ENC\[|^(?:vault|secret|op|arn|https?|file|ref|sha\d+)[:/]/i.test(value)) return false;
  if (/^[0-9a-f]{32,}$/i.test(value) && /\d/.test(value) && /[a-f]/i.test(value)) return entropy(value) >= 3;
  if (/\$\{|\{\{|[()]|example|change|placeholder|your|xxx/i.test(value)) return false;
  if (!/\d/.test(value) || !/[a-z]/.test(value) || !/[A-Z]/.test(value)) return false;
  if (/^[A-Za-z_]\w*(?:[./][A-Za-z_][\w-]*)+$/.test(value) || /^[A-Za-z]+(?:[-_][A-Za-z0-9]+)+$/.test(value)) return false;
  if ((value.match(/[A-Z][a-z]{2,}/g) || []).join('').length >= value.length * 0.6) return false;
  return entropy(value) >= 3;
};

/** Passwords in config files that have no quotes, or are too short for the quoted check. */
const unquoted = content => {
  const npm = NPMRC.exec(content);
  const m = npm || SETTING.exec(content);
  if (!m) return null;
  const quote = /^(["'])(.*)\1,?$/.exec(m[2]);
  const value = quote ? quote[2] : m[2];
  return looksGenerated(value) ? { start: m[1].length + (quote ? 1 : 0), value } : null;
};

const KIND_SECRET = /^kind:\s*["']?Secret["']?\s*(?:#.*)?$/;

/**
 * Values in Kubernetes Secret manifests (kind: Secret), as {line, start, end, encoded}.
 * Values under data: are base64, so `encoded` is true; values under stringData: are plain text.
 */
const kubeSecretValues = lines => {
  const out = [];
  let doc = [];
  const flush = () => {
    if (doc.some(i => KIND_SECRET.test(lines[i]))) {
      let block = null;
      let multi = -1;
      doc.forEach(i => {
        const content = lines[i];
        const head = /^(data|stringData):\s*(?:#.*)?$/.exec(content);
        if (head) {
          block = head[1];
          multi = -1;
          return;
        }
        if (/^\S/.test(content)) block = null;
        if (!block || !content.trim() || /^\s*#/.test(content)) return;
        const lead = content.length - content.trimStart().length;
        if (multi >= 0 && lead > multi) {
          out.push({ line: i, start: lead, end: content.trimEnd().length, encoded: block === 'data' });
          return;
        }
        multi = -1;
        const kv = /^(\s+["']?[\w.-]+["']?\s*:\s*)(\S.*?)\s*$/.exec(content);
        if (!kv || /^\{\{/.test(kv[2])) return; // Helm templates such as {{ .Values.password | b64enc }}
        if (/^[|>][-+]?\d*$/.test(kv[2])) multi = lead;
        else out.push({ line: i, start: kv[1].length, end: kv[1].length + kv[2].length, encoded: block === 'data' });
      });
    }
    doc = [];
  };
  lines.forEach((content, i) => {
    if (/^---/.test(content)) flush();
    else doc.push(i);
  });
  flush();
  return out;
};

/** Known keys inside a base64 value, such as a GitHub token in a Kubernetes Secret. */
const decodedRules = value => {
  const raw = value.replace(/^["']|["']$/g, '');
  if (raw.length < 16 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return [];
  const decoded = Buffer.from(raw, 'base64').toString('utf8');
  const matching = rules => rules.filter(([, regex, real]) => [...decoded.matchAll(regex)].some(m => !real || real(m)));
  return matching(RULES).map(([rule]) => rule);
};

/**
 * False for files whose values shouldn't be judged by name: SealedSecret and SOPS values are encrypted, and
 * a Kubernetes Secret is base64, checked separately. Diffs may leave out the line that says so, so callers
 * that read one look at the whole file for findings marked `bare`.
 */
const plainConfig = text => !/^kind:\s*["']?(?:Sealed)?Secret\b|^sops:/m.test(text);

/**
 * Findings as {rule, line, start, end, hash}. The secret itself is never returned.
 * `loose` also flags random-looking strings with no known format, marked `loose: true`. Only the editor
 * uses them: they would block commits too often to be used by the commit guard.
 * `file` turns on checks for config files, whose unquoted values are marked `bare: true`.
 */
const scanText = (text, dismissed = [], { loose = false, file = '' } = {}) => {
  const skip = new Set(dismissed);
  const findings = [];
  const config = CONFIG.test(file) && plainConfig(text);
  // Most files hold no key at all, so each pattern is tried once on the whole text before going line by line.
  const present = rules => rules.filter(([, regex]) => text.search(regex) >= 0);
  const established = present(ESTABLISHED);
  const recent = present(RECENT);
  text.split(/\r?\n/).forEach((content, line) => {
    if (content.includes('ignoreit:allow')) return;
    const add = (rule, start, value, extra) => {
      // Every private key shares the same header, so dismissing one must not hide them all.
      const id = rule === 'private key' ? null : hash(value);
      if (skip.has(id) || findings.some(f => f.line === line && start < f.end && f.start < start + value.length)) return;
      findings.push({ rule, line, start, end: start + value.length, hash: id, ...extra });
    };
    const known = (rules, each) => rules.forEach(([rule, regex, real]) => {
      for (const m of content.matchAll(regex)) if (!real || real(m)) each(rule, m.index, m[0]);
    });
    // Known formats are found on any line. The checks that guess are slow and mostly wrong on a very long
    // line, such as minified code or data.
    const long = content.length > 5000;
    known(established, add);
    const quoted = long ? [] : [...content.matchAll(GENERIC)].map(m => ({ value: m[1], start: m.index + m[0].lastIndexOf(m[1]) }))
      .filter(({ value }) => !/^(?:\$\{|\{\{|<|%|process\.env|https?:)/.test(value) && /\d/.test(value) && entropy(value) >= 3.5);
    const around = (list, start, value) => list.find(q => q.start <= start && start + value.length <= q.start + q.value.length);
    const addRecent = (rule, start, value) => {
      // Found before as a quoted secret: it stays the same finding with a better name, so all of it is hidden,
      // checks still fail on it, and "Not a secret" still counts.
      const before = around(quoted, start, value);
      if (before) add(rule, before.start, before.value);
      else add(rule, start, value, rule === DATABASE && { url: true });
    };
    known(recent, addRecent);
    if (long) return;
    for (const m of content.matchAll(AWS_SECRET)) {
      if (!/EXAMPLE/.test(m[1]) && entropy(m[1]) >= 4) addRecent('AWS secret key', m.index + m[0].lastIndexOf(m[1]), m[1]);
    }
    quoted.forEach(({ start, value }) => add('hard-coded secret', start, value));
    const setting = config && !/^\s*(?:#|;)/.test(content) && unquoted(content);
    if (setting) add('hard-coded secret', setting.start, setting.value, { bare: true });
    // Comments and public keys are left out: both are often random and rarely secret.
    if (!loose || NOISY.test(file) || /^\s*(?:\/\/|#|\*|\/\*|<!--)/.test(content) || /public|pubkey/i.test(content)) return;
    for (const m of content.matchAll(ASSIGNED)) {
      const [, name, , value] = m;
      if (NOT_SECRET.test(name.split('.').pop()) || !looksRandom(value)) continue;
      add('random string', m.index + m[0].lastIndexOf(value), value, { loose: true });
    }
  });
  // Kubernetes Secrets keep values in base64, so a key inside one is found only after decoding it.
  if (/^kind:\s*["']?Secret/m.test(text)) {
    const lines = text.split(/\r?\n/);
    kubeSecretValues(lines).filter(v => v.encoded && !lines[v.line].includes('ignoreit:allow')).forEach(({ line, start, end }) => {
      const value = lines[line].slice(start, end);
      const id = hash(value);
      if (skip.has(id) || findings.some(f => f.line === line && start < f.end && f.start < end)) return;
      const [rule] = decodedRules(value);
      if (rule) findings.push({ rule, line, start, end, hash: id, encoded: true });
    });
  }
  return findings;
};

/**
 * Keys inside base64 values of a Kubernetes Secret, on the given lines (0-based) of the whole file.
 * Diffs hold only changed lines, which may leave out "kind: Secret", so they check the whole staged file.
 */
const encodedOnLines = (text, lines, dismissed = []) => (/^kind:\s*["']?Secret/m.test(text)
  ? scanText(text, dismissed).filter(f => f.encoded && lines.has(f.line)) : []);

/** Findings that are a good guess rather than a known key format. The commit guard mentions them but never blocks on them. */
const isGuess = finding => Boolean(finding.bare) || finding.rule === DATABASE;

const isSecretFile = file => {
  const name = file.split('/').pop().toLowerCase();
  if (/^\.env(?:\..+)?$/.test(name)) return !/\.(?:example|sample|template|dist|defaults)$/.test(name);
  return /^id_(?:rsa|dsa|ecdsa|ed25519)$/.test(name) || /\.(?:p12|pfx|jks|keystore)$/.test(name);
};

module.exports = { RULES, RULES_VERSION, scanText, isSecretFile, entropy, looksRandom, kubeSecretValues, encodedOnLines, plainConfig, isGuess };
