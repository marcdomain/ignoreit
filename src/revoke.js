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
  'npm token': ['npm', 'https://docs.npmjs.com/revoking-access-tokens'],
  'AWS secret key': ['AWS', 'https://console.aws.amazon.com/iam/home#/security_credentials'],
  'Slack webhook': ['Slack', 'https://api.slack.com/apps'],
  'Stripe webhook secret': ['Stripe', 'https://dashboard.stripe.com/webhooks'],
  'SendGrid API key': ['SendGrid', 'https://app.sendgrid.com/settings/api_keys'],
  'Twilio API key': ['Twilio', 'https://console.twilio.com/'],
  'Hugging Face token': ['Hugging Face', 'https://huggingface.co/settings/tokens'],
  'PyPI token': ['PyPI', 'https://pypi.org/manage/account/'],
  'DigitalOcean token': ['DigitalOcean', 'https://cloud.digitalocean.com/account/api/tokens'],
  'Docker Hub token': ['Docker', 'https://app.docker.com/settings/personal-access-tokens'],
  'Terraform Cloud token': ['Terraform Cloud', 'https://app.terraform.io/app/settings/tokens'],
  'Atlassian token': ['Atlassian', 'https://id.atlassian.com/manage-profile/security/api-tokens'],
  'Linear API key': ['Linear', 'https://linear.app/settings'],
  'Groq API key': ['Groq', 'https://console.groq.com/keys'],
  'xAI API key': ['xAI', 'https://console.x.ai/']
};

/** {site, url} for a finding's rule, or null. */
const revokePage = rule => (PAGES[rule] ? { site: PAGES[rule][0], url: PAGES[rule][1] } : null);

module.exports = { revokePage };
