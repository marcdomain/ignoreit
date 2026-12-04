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

/** Findings as {rule, line, start, end, hash}. The secret itself is never returned. */
const scanText = (text, dismissed = []) => {
  const skip = new Set(dismissed);
  const findings = [];
  text.split(/\r?\n/).forEach((content, line) => {
    if (content.length > 5000 || content.includes('ignoreit:allow')) return;
    const add = (rule, start, value) => {
      // Every private key shares the same header, so dismissing one must not hide them all.
      const id = rule === 'private key' ? null : hash(value);
      if (skip.has(id) || findings.some(f => f.line === line && start < f.end && f.start < start + value.length)) return;
      findings.push({ rule, line, start, end: start + value.length, hash: id });
    };
    RULES.forEach(([rule, regex]) => {
      for (const m of content.matchAll(regex)) add(rule, m.index, m[0]);
    });
    for (const m of content.matchAll(GENERIC)) {
      const value = m[1];
      if (/^(?:\$\{|\{\{|<|%|process\.env|https?:)/.test(value) || !/\d/.test(value) || entropy(value) < 3.5) continue;
      add('hard-coded secret', m.index + m[0].lastIndexOf(value), value);
    }
  });
  return findings;
};

const isSecretFile = file => {
  const name = file.split('/').pop().toLowerCase();
  if (/^\.env(?:\..+)?$/.test(name)) return !/\.(?:example|sample|template|dist|defaults)$/.test(name);
  return /^id_(?:rsa|dsa|ecdsa|ed25519)$/.test(name) || /\.(?:p12|pfx|jks|keystore)$/.test(name);
};

module.exports = { scanText, isSecretFile, entropy };
