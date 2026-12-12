const { parseTree, findNodeAtOffset, modify, applyEdits, getNodeValue } = require('jsonc-parser');

const WORKFLOW = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/;
const LAUNCH = /(?:^|\/)\.vscode\/launch\.json$/;
const TASKS = /(?:^|\/)\.vscode\/tasks\.json$/;

/** 'workflow', 'launch', 'tasks' or null, from a forward-slash path. */
const kindOf = file => (WORKFLOW.test(file) ? 'workflow' : LAUNCH.test(file) ? 'launch' : TASKS.test(file) ? 'tasks' : null);

/** GitHub refuses secret names that start with GITHUB_. */
const secretName = name => name.toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/^GITHUB_/, 'GH_').replace(/^(?=[0-9])/, '_');

/**
 * The env entry of a launch configuration at a text offset, as {path, name, value, envFile},
 * or null when the offset is not inside a string in "env".
 */
const envEntry = (text, offset) => {
  const root = parseTree(text, [], { allowTrailingComma: true });
  const node = root && findNodeAtOffset(root, offset, true);
  if (!node || node.type !== 'string' || !node.parent || node.parent.type !== 'property' || node.parent.children[1] !== node) return null;
  const env = node.parent.parent;
  const envProperty = env && env.parent;
  if (!envProperty || envProperty.type !== 'property' || envProperty.children[0].value !== 'env') return null;
  const config = envProperty.parent;
  const list = config.parent;
  const top = list && list.parent;
  if (!list || list.type !== 'array' || !top || top.type !== 'property' || top.children[0].value !== 'configurations') return null;
  const values = getNodeValue(config);
  return {
    path: ['configurations', list.children.indexOf(config)],
    name: node.parent.children[0].value,
    value: node.value,
    envFile: typeof values.envFile === 'string' ? values.envFile : null
  };
};

/** launch.json without the env entry, and with envFile set when it had none. */
const withoutEntry = (text, entry, envFile) => {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const indent = (/^([ \t]+)"/m.exec(text) || [null, '\t'])[1];
  const formattingOptions = { insertSpaces: indent[0] === ' ', tabSize: indent[0] === ' ' ? indent.length : 4, eol };
  let out = applyEdits(text, modify(text, [...entry.path, 'env', entry.name], undefined, { formattingOptions }));
  if (!entry.envFile) out = applyEdits(out, modify(out, [...entry.path, 'envFile'], envFile, { formattingOptions }));
  return out;
};

module.exports = { kindOf, secretName, envEntry, withoutEntry };
