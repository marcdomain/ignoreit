const { scanText } = require('./secrets');

const MAX_SIZE = 1024 * 1024;
const ASSIGN = /^(\s*(?:export\s+)?[\w.-]+\s*[=:]\s*)(\S.*?)\s*$/;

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

/**
 * Ranges to hide on screen, as {line, start, end, secret}: values in .env-style files, private key bodies,
 * and anything the secret scanner recognises in any file (`secret` is true for those).
 */
const hiddenRanges = (text, file) => {
  if (text.length > MAX_SIZE || text.includes('\0')) return [];
  const lines = text.split(/\r?\n/);
  const ranges = [];
  const whole = line => ranges.push({ line, start: 0, end: lines[line].length, secret: false });

  if (isEnvFile(file)) {
    let open = null;
    lines.forEach((content, line) => {
      if (open) {
        whole(line);
        if (content.includes(open)) open = null;
        return;
      }
      if (/^\s*#/.test(content)) return;
      const match = ASSIGN.exec(content);
      if (!match) return;
      ranges.push({ line, start: match[1].length, end: match[1].length + match[2].length, secret: false });
      open = opensQuote(match[2]);
    });
  }

  let inKey = false;
  lines.forEach((content, line) => {
    if (/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY/.test(content)) inKey = true;
    else if (/-----END (?:[A-Z]+ )*PRIVATE KEY/.test(content)) inKey = false;
    else if (inKey && content.trim()) whole(line);
  });

  scanText(text).filter(f => f.rule !== 'private key').forEach(f => ranges.push({ line: f.line, start: f.start, end: f.end, secret: true }));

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

module.exports = { hiddenRanges, isEnvFile };
