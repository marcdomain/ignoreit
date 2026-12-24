// Copied into .git/ignoreit for the commit guard, so this file must not have dependencies.
/**
 * "Not a secret" choices shared with the team, committed at the root of the project. It holds SHA-256
 * hashes, never the values: { "notSecrets": ["9f86d0…"] }.
 */
const FILE = '.ignoreit.json';
const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

const parse = text => {
  try {
    const data = JSON.parse(text);
    return data && Array.isArray(data.notSecrets) ? data.notSecrets.filter(isHash) : [];
  } catch (_) {
    return [];
  }
};

/** The file's text with more hashes, one per line and sorted so branches merge cleanly. Null when it isn't valid JSON. */
const add = (text, hashes) => {
  let data = {};
  if (text && text.trim()) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      return null;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  }
  const notSecrets = [...new Set([...parse(text || ''), ...hashes.filter(isHash)])].sort();
  return `${JSON.stringify({ ...data, notSecrets }, null, 2)}\n`;
};

module.exports = { FILE, parse, add };
