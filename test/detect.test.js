const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RULES, scanText } = require('../src/secrets');
const guard = require('../src/guard');
const history = require('../src/history');
const shared = require('../src/shared');
const { hiddenRanges } = require('../src/mask');
const { scanStaged } = require('../src/staged');
const { sharingApp, Sharing } = require('../src/sharing');

// Every value here is fake, and built at runtime so secret scanners skip this file.
const LETTERS = 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7bC9dE2fG4hJ6kL8mN1pQ3rS5tU7vW9xY2zA4bC6dE8fG1hJ3kL5';
const HEX = '3f9a1c7e5b2d8046af31c95e7d2b60814ce9f7a35d1b8264c0e7a94f3b5d1862';
const some = n => LETTERS.slice(0, n);
const hex = n => HEX.slice(0, n);
const KEYS = {
  'AWS access key': 'AKIA' + 'Z7Q2M9X4T1B8K3V6',
  'GitHub token': 'ghp_' + some(36),
  'GitLab token': 'glrt-' + some(20),
  'Slack token': `xapp-1-A012BCDEF3-1234567890123-${hex(64)}`,
  'Slack webhook': `https://hooks.slack.com/services/T01ABCDEF2/B02GHIJKL3/${some(24)}`,
  'Discord webhook': `https://discord.com/api/webhooks/123456789012345678/${some(68)}`,
  'Stripe live key': 'sk_live_' + some(24),
  'Stripe webhook secret': 'whsec_' + some(32),
  'Google API key': 'AIza' + some(35),
  'Anthropic API key': 'sk-ant-' + some(40),
  'OpenAI API key': `sk-${some(20)}T3BlbkFJ${some(20)}`,
  'npm token': 'npm_' + some(36),
  'SendGrid API key': `SG.${some(22)}.${some(43)}`,
  'Twilio API key': 'SK' + hex(32),
  'Hugging Face token': 'hf_' + some(34),
  'PyPI token': 'pypi-' + 'AgEIcHlwaS5vcmc' + some(70),
  'DigitalOcean token': 'dop_v1_' + hex(64),
  'Docker Hub token': 'dckr_pat_' + some(27),
  'Shopify token': 'shpat_' + hex(32),
  'Vault token': 'hvs.' + some(80),
  'Terraform Cloud token': `${some(14)}.atlasv1.${some(67)}`,
  'Atlassian token': 'ATATT3xFfGF0' + some(70),
  'Linear API key': 'lin_api_' + some(40),
  'Groq API key': 'gsk_' + some(52),
  'xAI API key': 'xai-' + some(80),
  'Databricks token': 'dapi' + hex(32),
  'Supabase secret key': 'sb_secret_' + some(31),
  'Grafana token': `glsa_${some(32)}_1a2b3c4d`,
  'Telegram bot token': '1234567890:AA' + some(33),
  'Azure storage key': `AccountKey=${some(86)}==`,
  'database URL with a password': 'postgres://' + 'admin:S3cr3tPw0rd9x@db.prod.io:5432/app',
  'private key': '-----BEGIN PRIVATE ' + 'KEY-----'
};

test('every kind of key is found as a plain argument, on a normal line and on a very long one', () => {
  assert.deepStrictEqual(Object.keys(KEYS).sort(), [...new Set(RULES.map(([name]) => name))].sort(), 'every rule has a sample');
  Object.entries(KEYS).forEach(([rule, key]) => {
    const line = `connect('${key}')`;
    const [found, ...rest] = scanText(line);
    assert.ok(found, `${rule} was missed`);
    assert.strictEqual(found.rule, rule);
    assert.deepStrictEqual(rest, [], rule);
    assert.ok(line.slice(found.start, found.end).startsWith(key.slice(0, 20)), rule);
    assert.strictEqual((scanText(`{"a":"${'x '.repeat(3000)}","b":"${key}"}`)[0] || {}).rule, rule, `${rule} on a long line`);
  });
});

test('passwords without quotes are found in config files', () => {
  const cases = [
    ['a.yml', 'env:\n  password: Tr0ub4dor3xYz9Qw2'], ['a.yaml', '  - DB_PASSWORD: "Tr0ub4dor3xYz9"  # prod'],
    ['prod.env', `API_KEY=${some(32)}`], ['.env.example', `export CLIENT_SECRET=${some(24)}`], ['Dockerfile', `ENV API_KEY=${some(32)}`],
    ['app.properties', 'spring.datasource.password=Tr0ub4dor3xYz9'], ['app.ini', `secret_key = ${hex(40)}`],
    ['.npmrc', `//registry.npmjs.org/:_authToken=${some(36)}`], ['config', `aws_secret_access_key = ${some(40)}`]
  ];
  cases.forEach(([file, text]) => assert.strictEqual(scanText(text, [], { file }).length, 1, `${file}: ${text}`));
  // Code isn't a config file: these are variables, not values.
  assert.deepStrictEqual(scanText('password: Tr0ub4dor3xYz9Qw2', [], { file: 'a.js' }), []);
});

test('placeholders, references, encrypted values and local databases are not flagged', () => {
  const yaml = ['password: ${DB_PASSWORD}', 'password: {{ .Values.db.Password1 }}', 'token: ${{ secrets.TOKEN1 }}', 'password: changeme123ABC',
    'password: Your-Password-Here1', 'secretName: Prod-Tls-Cert-2024a', 'secret: my-app-Secret-2024', 'password: !vault Tr0ub4dor3xYz9Qw2',
    'password: ENC[AES256_GCM,data:Tr0ub4dor3xYz9]', 'token: vault:secret/data/App1#Token2', 'token: op://Prod1/App/Token', 'password_file: /run/Secrets1/dbPass',
    'secret: arn:aws:secretsmanager:eu-west-1:123456789012:secret:Prod1', 'max_tokens: 4096', 'token: config.auth.Token1', '# password: Tr0ub4dor3xYz9Qw2', 'password:', 'api_key: MyServiceApiKey2024'];
  yaml.forEach(text => assert.deepStrictEqual(scanText(text, [], { file: 'a.yml' }), [], text));
  const urls = ['postgres://postgres:postgres1@localhost:5432/app', 'postgres://app:Tr0ub4dor3@db:5432/app', 'mysql://root:Tr0ub4dor3@127.0.0.1/app',
    'postgres://user:password1@db.example.com/app', 'postgres://user:${DB_PASS1}@db.prod.io/app', 'redis://:changeme1@cache.prod.io', 'postgres://db.prod.io/app',
    'mongodb://u:Tr0ub4dor3@mongo.default.svc.cluster.local/app', 'https://hooks.slack.com/services/T000/B000/XXXX', 'postgres://user:yourpassword1@db.prod.io/app'];
  urls.forEach(url => assert.deepStrictEqual(scanText(`connect("${url}")`), [], url));
  assert.deepStrictEqual(scanText('kind: SealedSecret\nspec:\n  password: AgBy3i4OJSWK9PiTySYZZA9rO43', [], { file: 'a.yml' }), []);
  assert.deepStrictEqual(scanText('password: ' + 'AgBy3i4OJSWK9PiTySYZZA9rO43\nsops:\n  version: 3', [], { file: 'a.yml' }), []);
  assert.deepStrictEqual(scanText('aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', [], { file: 'config' }), []);
});

test('a big file is scanned quickly', () => {
  const start = Date.now();
  scanText('const value = compute(alpha, "text 12345");\n'.repeat(20000), [], { file: 'a.js', loose: true });
  scanText('a:b@c.d/e_f-g.'.repeat(70000), [], { file: 'a.json' });
  scanText(`postgres://${'a'.repeat(900000)}`, [], { file: 'a.json' });
  assert.ok(Date.now() - start < 5000, `${Date.now() - start} ms`);
});

const repo = t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ignoreit detect-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim();
  run('init', '-q');
  [['user.email', 'test@example.com'], ['user.name', 'Test'], ['commit.gpgsign', 'false']].forEach(([k, v]) => run('config', k, v));
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  };
  const hook = () => spawnSync(process.execPath, [path.join(dir, '.git', 'ignoreit', 'pre-commit.js')], { cwd: dir, encoding: 'utf8' });
  const check = (...args) => {
    const env = { ...process.env };
    delete env.GITHUB_ACTIONS;
    return spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'ignoreit.js'), 'check', dir, ...args], { encoding: 'utf8', env });
  };
  return { dir, run, write, hook, check };
};
const hashOf = value => require('crypto').createHash('sha256').update(value).digest('hex');

test('a guard from an older version gets the newest checks, and one that is off stays off', async t => {
  const { dir } = repo(t);
  const at = name => path.join(dir, '.git', 'ignoreit', name);
  await guard.writeConfig(dir, {});
  assert.ok(!fs.existsSync(at('pre-commit.js')));
  await guard.install(dir);
  fs.writeFileSync(at('secrets.js'), '// old');
  fs.unlinkSync(at('shared.js'));
  await guard.writeConfig(dir, {});
  ['secrets.js', 'shared.js'].forEach(name => assert.strictEqual(fs.readFileSync(at(name), 'utf8'), fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8')));
  await guard.uninstall(dir);
  await guard.writeConfig(dir, {});
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, '.git', 'ignoreit')), []);
});

test('the guard, the staged check and the history agree on config files, and skip encrypted ones', async t => {
  const { dir, run, write, hook } = repo(t);
  await guard.install(dir);
  write('app.yml', 'db:\n  password: Tr0ub4dor3xYz9Qw2\n');
  run('add', '-A');
  // A guess is mentioned, and never blocks the commit.
  const guess = hook();
  assert.match(guess.stderr, /does not block the commit[^]*app\.yml:2: possible hard-coded secret/);
  assert.strictEqual(guess.status, 0);
  assert.deepStrictEqual((await scanStaged(dir)).map(f => [f.file, f.line]), [['app.yml', 2]]);
  run('rm', '-q', '--cached', 'app.yml');
  fs.unlinkSync(path.join(dir, 'app.yml'));

  // Only the changed line is in the diff, so what says it's encrypted is not.
  write('sealed.yml', 'kind: SealedSecret\nspec:\n  password: AgBy3i4OJSWK9PiTySYZZA9rO43\n');
  run('add', '-A');
  run('commit', '-qm', 'sealed', '--no-verify');
  write('sealed.yml', 'kind: SealedSecret\nspec:\n  password: AgCx7k2PLTXM8QjUzTZAAB1sP54\n');
  run('add', '-A');
  assert.strictEqual(hook().status, 0);
  assert.deepStrictEqual(await scanStaged(dir), []);
  assert.deepStrictEqual(await history.scanHistory(dir), []);
});

test('"Not a secret" shared in .ignoreit.json counts for the guard and CI, and holds no values', async t => {
  const { dir, run, write, hook, check } = repo(t);
  await guard.install(dir);
  const key = KEYS['SendGrid API key'];
  write('mail.js', `connect('${key}')\n`);
  run('add', '-A');
  assert.strictEqual(hook().status, 1);
  assert.strictEqual(check().status, 1);
  const text = shared.add(null, [hashOf(key)]);
  assert.ok(!text.includes(key));
  write(shared.FILE, text);
  assert.strictEqual(hook().status, 0);
  assert.strictEqual(check().status, 0);

  assert.strictEqual(shared.add(text, [hashOf(key)]), text);
  assert.deepStrictEqual(JSON.parse(shared.add('{"note":"ours"}', ['not a hash'])), { note: 'ours', notSecrets: [] });
  assert.strictEqual(shared.add('{ broken', [hashOf(key)]), null);
  assert.deepStrictEqual(shared.parse('{"notSecrets":[1,"x",null]}'), []);
});

test('with --base a change cannot excuse its own secrets', t => {
  const { run, write, check } = repo(t);
  write('readme.md', 'hello');
  run('add', '-A');
  run('commit', '-qm', 'base');
  const base = run('rev-parse', 'HEAD');
  const key = KEYS['SendGrid API key'];
  write('mail.js', `connect('${key}')\n`);
  write('.vscode/settings.json', '{ "ignoreit.secretAllow": ["mail.js"] }');
  write(shared.FILE, shared.add(null, [hashOf(key)]));
  assert.strictEqual(check().status, 0);
  const strict = check('--base', base);
  assert.strictEqual(strict.status, 1);
  assert.match(strict.stdout, /mail\.js:1 {2}possible SendGrid API key/);
  assert.ok(!strict.stdout.includes(key));
  // Once merged, the exceptions count.
  run('add', '-A');
  run('commit', '-qm', 'merged');
  assert.strictEqual(check('--base', run('rev-parse', 'HEAD')).status, 0);
  ['nope', '--staged', '--output=x'].forEach(ref => assert.strictEqual(check('--base', ref).status, 2, ref));
  assert.strictEqual(check('--base').status, 2);
});

test('Zoom is checked less often outside a meeting', async t => {
  const seen = {};
  await sharingApp('darwin', (cmd, args, options, done) => done(new Error('none'), ''), seen);
  assert.strictEqual(seen.meeting, false);
  await sharingApp('darwin', (cmd, args, options, done) => done(null, cmd === 'pgrep' ? '42\n' : '0'), seen);
  assert.strictEqual(seen.meeting, true);

  const count = async meeting => {
    let checks = 0;
    const sharing = new Sharing({ dir: os.tmpdir() });
    t.after(() => sharing.dispose());
    sharing.watchApps({ every: 10, idle: 5000, detect: async (platform, exec, state) => { checks++; state.meeting = meeting; return null; } });
    await new Promise(resolve => setTimeout(resolve, 200));
    sharing.dispose();
    return checks;
  };
  assert.strictEqual(await count(false), 1);
  assert.ok(await count(true) > 3);
});

test('the CI check fails on every kind of exposed secret, also on a long line or without quotes', t => {
  const { write, check } = repo(t);
  write('new.js', `connect('${KEYS['SendGrid API key']}')\nconst text = "${'x '.repeat(3000)}${KEYS['GitHub token']}"\n`);
  write('app.yml', 'db:\n  password: Tr0ub4dor3xYz9Qw2\n');
  const result = check();
  assert.strictEqual(result.status, 1);
  assert.match(result.stdout, /new\.js:1 {2}possible SendGrid API key/);
  assert.match(result.stdout, /3 possible secrets/);
});

test('a value marked "Not a secret" before an update stays that way', () => {
  const token = `prefix.${KEYS['SendGrid API key']}`;
  assert.strictEqual(scanText(`const token = "${token}"`).length, 1);
  assert.deepStrictEqual(scanText(`const token = "${token}"`, [hashOf(token)]), []);
  // And all of it is hidden on screen, not only the part with a known format.
  const line = `const token = "${token}.end"`;
  const [range] = hiddenRanges(line, 'a.js');
  assert.strictEqual(line.slice(range.start, range.end), `${token}.end`);
});

test('the check explains when Git is missing or refuses a project of another user', t => {
  const { dir, check } = repo(t);
  const bin = path.join(__dirname, '..', 'bin', 'ignoreit.js');
  const missing = spawnSync(process.execPath, [bin, 'check', dir], { encoding: 'utf8', env: { PATH: '', Path: '' } });
  assert.strictEqual(missing.status, 2);
  assert.match(missing.stderr, /Git is not installed/);
  // Git's own switch for its tests: every project counts as someone else's.
  const settings = path.join(dir, '.git', 'empty');
  fs.writeFileSync(settings, '');
  const env = { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_GLOBAL: settings, GIT_CONFIG_NOSYSTEM: '1' };
  const refused = spawnSync(process.execPath, [bin, 'check', dir], { encoding: 'utf8', env });
  assert.strictEqual(refused.status, 2);
  assert.match(refused.stderr, /belongs to another user[^]*safe\.directory/);
  // Anything else Git says is passed on.
  fs.writeFileSync(settings, '[broken');
  const broken = spawnSync(process.execPath, [bin, 'check', dir], { encoding: 'utf8', env });
  assert.strictEqual(broken.status, 2);
  assert.match(broken.stderr, /Git can't read this project: .*config/);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ignoreit none-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  [[outside, /not inside a Git repository/], [path.join(outside, 'missing'), /there is no folder/]].forEach(([folder, message]) => {
    const none = spawnSync(process.execPath, [bin, 'check', folder], { encoding: 'utf8' });
    assert.strictEqual(none.status, 2);
    assert.match(none.stderr, message);
  });
  assert.strictEqual(check().status, 0);
});
