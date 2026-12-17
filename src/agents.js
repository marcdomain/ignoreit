const fs = require('fs');
const path = require('path');

/** Claude Code has no ignore file: it reads deny rules from its project settings. */
const CLAUDE = '.claude/settings.json';

/**
 * AI coding tools and the file each one reads to skip files. A tool counts as used in a project when
 * its extension is installed, the editor is that tool, or the project has one of its files.
 */
const TOOLS = [
  { name: 'Claude Code', file: CLAUDE, extensions: ['anthropic.claude-code'], markers: ['.claude', 'CLAUDE.md'] },
  { name: 'Cursor', file: '.cursorignore', app: /cursor/i, markers: ['.cursor', '.cursorrules'] },
  { name: 'Windsurf', file: '.codeiumignore', app: /windsurf/i, extensions: ['codeium.codeium', 'codeium.windsurf'], markers: ['.windsurf', '.windsurfrules'] },
  { name: 'Gemini Code Assist', file: '.aiexclude', extensions: ['google.geminicodeassist'] },
  { name: 'Gemini CLI', file: '.geminiignore', markers: ['GEMINI.md', '.gemini'] },
  { name: 'Cline', file: '.clineignore', extensions: ['saoudrizwan.claude-dev'], markers: ['.clinerules'] },
  { name: 'Roo Code', file: '.rooignore', extensions: ['rooveterinaryinc.roo-cline'], markers: ['.roo', '.roomodes'] },
  { name: 'Continue', file: '.continueignore', extensions: ['continue.continue'], markers: ['.continue'] },
  { name: 'Aider', file: '.aiderignore', markers: ['.aider.conf.yml', '.aider.chat.history.md'] }
];

/** The tools used in `folder`, given the installed extension ids and the editor's name. */
const detect = (folder, { extensions = [], appName = '' } = {}) => {
  const installed = new Set(extensions.map(id => id.toLowerCase()));
  return TOOLS.filter(tool => (tool.extensions || []).some(id => installed.has(id))
    || (tool.app && tool.app.test(appName))
    || (tool.markers || []).some(marker => fs.existsSync(path.join(folder, marker))));
};

const toolOf = file => TOOLS.find(tool => tool.file === file) || null;

/** A .gitignore-style pattern as a Claude Code Read rule. Bare names match at any depth there too. */
const claudeRule = pattern => {
  const body = pattern.replace(/^\.\//, '');
  if (body.endsWith('/')) return `Read(${body.startsWith('/') ? `.${body}` : body}**)`;
  return `Read(${body.startsWith('/') ? `.${body}` : body})`;
};

const parse = text => {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch (_) {
    return null;
  }
};

/**
 * Adds Read deny rules to Claude Code settings text. Returns {content, added}, or null when the file
 * is not valid JSON, so a file being edited by hand is never overwritten.
 */
const addClaudeRules = (text, rules) => {
  const settings = text && text.trim() ? parse(text) : {};
  if (!settings) return null;
  const permissions = settings.permissions && typeof settings.permissions === 'object' ? settings.permissions : {};
  const deny = Array.isArray(permissions.deny) ? permissions.deny : [];
  const added = rules.filter(rule => !deny.includes(rule));
  if (!added.length) return { content: text, added };
  settings.permissions = { ...permissions, deny: [...deny, ...added] };
  return { content: `${JSON.stringify(settings, null, 2)}\n`, added };
};

/** Removes deny rules again. Returns the new text, '' when nothing is left, or null when it can't be read. */
const removeClaudeRules = (text, rules) => {
  const settings = parse(text);
  if (!settings || !settings.permissions || !Array.isArray(settings.permissions.deny)) return null;
  const drop = new Set(rules);
  settings.permissions.deny = settings.permissions.deny.filter(rule => !drop.has(rule));
  if (!settings.permissions.deny.length) delete settings.permissions.deny;
  if (!Object.keys(settings.permissions).length) delete settings.permissions;
  return Object.keys(settings).length ? `${JSON.stringify(settings, null, 2)}\n` : '';
};

/** The Read rules already in Claude Code settings text. */
const claudeRules = text => {
  const settings = parse(text || '');
  const deny = settings && settings.permissions && settings.permissions.deny;
  return Array.isArray(deny) ? deny : [];
};

module.exports = { TOOLS, CLAUDE, detect, toolOf, claudeRule, addClaudeRules, removeClaudeRules, claudeRules };
