/** On/off options, grouped in the ignoreit.additionalFeatures setting. Each one was its own setting before 7.9.0. */
const DEFAULTS = {
  hideValues: true,
  hideOnBlur: true,
  scanSecrets: true,
  findRandomStrings: true,
  alertNewSecrets: true,
  blockAiAgents: true,
  checkStaged: true,
  checkPackaging: true,
  scanHistory: true,
  checkEnv: true,
  updateEnvExample: false,
  suggestTemplates: true,
  explorerBadges: true,
  codeLens: true,
  statusBar: true
};
const SCOPES = ['workspaceFolderValue', 'workspaceValue', 'globalValue'];

/**
 * The most specific scope wins, so a project setting beats a user setting. Within one scope,
 * ignoreit.additionalFeatures beats the old separate setting.
 */
const resolve = (features, old, name) => {
  for (const scope of SCOPES) {
    const group = features && features[scope];
    if (group && typeof group[name] === 'boolean') return group[name];
    if (old && typeof old[scope] === 'boolean') return old[scope];
  }
  return DEFAULTS[name];
};

/** `config` is a WorkspaceConfiguration for 'ignoreit'. */
const feature = (config, name) => resolve(config.inspect('additionalFeatures'), config.inspect(name), name);

module.exports = { DEFAULTS, resolve, feature };
