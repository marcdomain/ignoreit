/** Where to revoke or rotate each kind of key. Generic findings have no page. */
const PAGES = {
  'AWS access key': ['AWS', 'https://console.aws.amazon.com/iam/home#/security_credentials'],
  'GitHub token': ['GitHub', 'https://github.com/settings/tokens'],
  'GitLab token': ['GitLab', 'https://gitlab.com/-/user_settings/personal_access_tokens'],
  'Slack token': ['Slack', 'https://api.slack.com/apps'],
  'Stripe live key': ['Stripe', 'https://dashboard.stripe.com/apikeys'],
  'Google API key': ['Google Cloud', 'https://console.cloud.google.com/apis/credentials'],
  'Anthropic API key': ['Anthropic', 'https://console.anthropic.com/settings/keys'],
  'OpenAI API key': ['OpenAI', 'https://platform.openai.com/api-keys'],
  'npm token': ['npm', 'https://docs.npmjs.com/revoking-access-tokens']
};

/** {site, url} for a finding's rule, or null. */
const revokePage = rule => (PAGES[rule] ? { site: PAGES[rule][0], url: PAGES[rule][1] } : null);

module.exports = { revokePage };
