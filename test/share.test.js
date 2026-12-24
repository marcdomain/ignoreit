const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { scanText, kubeSecretValues } = require('../src/secrets');
const { hiddenRanges } = require('../src/mask');
const { Sharing, sharingApp } = require('../src/sharing');

// Every value here is fake, built at runtime so secret scanners skip this file.
const TOKEN = 'ghp_' + 'FAKE'.repeat(9);
const b64 = text => Buffer.from(text).toString('base64');
const CLI = path.join(__dirname, '..', 'bin', 'ignoreit.js');

const SECRET = [
  'apiVersion: v1',
  'kind: Secret',
  'metadata:',
  '  name: app',
  'type: Opaque',
  'data:',
  `  token: ${b64(TOKEN)}`,
  `  user: "${b64('admin')}"`,
  '  helm: {{ .Values.password | b64enc }}',
  'stringData:',
  '  password: hunter2hunter2',
  '  cert: |',
  '    line one',
  '    line two',
  '---',
  'kind: ConfigMap',
  'data:',
  `  sample: ${b64(TOKEN)}`
].join('\n');

test('every value in a Kubernetes Secret is hidden on screen, and nothing in a ConfigMap is', () => {
  const lines = hiddenRanges(SECRET, 'k8s/secret.yaml').map(r => r.line);
  assert.deepStrictEqual(lines, [6, 7, 10, 12, 13]);
  assert.deepStrictEqual(kubeSecretValues(SECRET.split('\n')).filter(v => v.encoded).map(v => v.line), [6, 7], 'only data: values are base64');
});

test('a known key inside a base64 value in a Kubernetes Secret is found', () => {
  const found = scanText(SECRET);
  assert.deepStrictEqual(found.map(f => [f.rule, f.line, f.encoded]), [['GitHub token', 6, true]]);
  assert.ok(!scanText(SECRET.replace('kind: Secret', 'kind: ConfigMap')).length, 'only Secrets are decoded');
  assert.ok(!scanText(SECRET.replace(`token: ${b64(TOKEN)}`, `token: ${b64(TOKEN)} # ignoreit:allow`)).length);
  assert.ok(!scanText(SECRET, [found[0].hash]).length, 'a dismissed value stays dismissed');
});

test('a Zoom share is detected from its sharing windows, not from being in a meeting, on macOS only', async () => {
  // pgrep finds CptHost during a meeting; osascript counts Zoom's sharing border and toolbar windows.
  const fake = (pgrep, windows) => (cmd, args, options, done) => {
    if (cmd === 'pgrep') return done(pgrep ? null : new Error('none'), pgrep || '');
    return done(null, windows);
  };
  assert.strictEqual(await sharingApp('darwin', fake('4242\n', '2')), 'Zoom', 'sharing');
  assert.strictEqual(await sharingApp('darwin', fake('4242\n', '0')), null, 'in a meeting, not sharing');
  assert.strictEqual(await sharingApp('darwin', fake(null, '2')), null, 'no meeting');
  let asked = false;
  assert.strictEqual(await sharingApp('win32', () => { asked = true; }), null);
  assert.strictEqual(await sharingApp('linux', () => { asked = true; }), null);
  assert.ok(!asked, 'nothing is run on Windows or Linux');
});

test('values hide while Zoom shares, and the share ends when it stops', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ignoreit share-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let app = 'Zoom';
  let on = true;
  const changes = [];
  const sharing = new Sharing({ dir, onChange: share => changes.push(share && share.by) });
  t.after(() => sharing.dispose());
  await sharing.watchApps({ detect: async () => app, every: 60000, enabled: () => on });
  assert.strictEqual(sharing.state(), 'hide');
  assert.strictEqual(sharing.share.by, 'Zoom');
  sharing.allow();
  app = null;
  await sharing.watchApps({ detect: async () => app, every: 60000 });
  assert.strictEqual(sharing.state(), null);
  app = 'Zoom';
  on = false;
  await sharing.watchApps({ detect: async () => app, every: 60000, enabled: () => on });
  assert.strictEqual(sharing.state(), null, 'nothing is checked with followScreenSharing off');
  assert.deepStrictEqual(changes, ['Zoom', null]);
});

test('ignoreit check finds keys Git would commit, never prints them, and skips allowed files', t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ignoreit cli-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  };
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' } });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  write('src/app.js', 'const app = 1;\n');
  assert.strictEqual(run('check').status, 0);
  write('src/config.js', `module.exports = { token: "${TOKEN}" };\n`);
  write('k8s/secret.yaml', `kind: Secret\ndata:\n  token: ${b64(TOKEN)}\n`);
  write('.env', 'A=1\n');
  let result = run('check');
  assert.strictEqual(result.status, 1);
  assert.match(result.stdout, /src\/config\.js:1 {2}possible GitHub token/);
  assert.match(result.stdout, /k8s\/secret\.yaml:3 {2}possible GitHub token, base64-encoded/);
  assert.match(result.stdout, /\.env {2}a secret file/);
  assert.ok(!result.stdout.includes(TOKEN) && !result.stdout.includes(b64(TOKEN)), 'values are never printed');
  write('.gitignore', '.env\n');
  write('.vscode/settings.json', '{\n  // allowed\n  "ignoreit.secretAllow": ["k8s/"]\n}\n');
  result = run('check');
  assert.ok(!/^(?:k8s|\.env)/m.test(result.stdout), result.stdout);
  execFileSync('git', ['add', 'src/app.js'], { cwd: dir });
  assert.strictEqual(run('check', '--staged').status, 0, 'only staged changes');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  assert.strictEqual(run('check', '--staged').status, 1);
  assert.strictEqual(run('nonsense').status, 2);
});

test('changing one value in a committed Kubernetes Secret is caught by the staged check and the commit guard', async t => {
  const { scanStaged } = require('../src/staged');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ignoreit k8s-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sh = (...args) => execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' } });
  const file = path.join(dir, 'secret.yaml');
  sh('init', '-q');
  fs.writeFileSync(file, `kind: Secret\ndata:\n  user: ${b64('admin')}\n  token: ${b64('placeholder')}\n`);
  sh('add', '-A');
  sh('commit', '-qm', 'secret');
  fs.writeFileSync(file, `kind: Secret\ndata:\n  user: ${b64('admin')}\n  token: ${b64(TOKEN)}\n`);
  sh('add', '-A');
  const found = await scanStaged(dir);
  assert.deepStrictEqual(found.map(f => [f.file, f.line, f.rule]), [['secret.yaml', 4, 'GitHub token']]);
  // The commit guard runs from .git/ignoreit with only these three files.
  const hook = path.join(dir, '.git', 'ignoreit');
  fs.mkdirSync(hook);
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'hook', 'pre-commit.js'), path.join(hook, 'pre-commit.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'secrets.js'), path.join(hook, 'secrets.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'src', 'shared.js'), path.join(hook, 'shared.js'));
  const result = spawnSync(process.execPath, [path.join(hook, 'pre-commit.js')], { cwd: dir, encoding: 'utf8' });
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /secret\.yaml:4: possible GitHub token, base64-encoded/);
  assert.ok(!result.stderr.includes(b64(TOKEN)));
});
