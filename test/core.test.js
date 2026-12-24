const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const env = require('../src/env');
const p = require('../src/patterns');
const git = require('../src/git');
const guard = require('../src/guard');
const { scanText } = require('../src/secrets');
const { suggest } = require('../src/templates');
const { scanFolder } = require('../src/scan');
const history = require('../src/history');
const { hiddenRanges, isSecretName, DEFAULT_FILES } = require('../src/mask');
const { ruleStats, describe } = require('../src/rules');
const { revokePage } = require('../src/revoke');

// Every value in these tests is fake. Built at runtime so secret scanners do not flag this file.
const TOKEN = 'ghp_' + 'FAKE'.repeat(9);

const repo = t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ignoreit test-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString();
  run('init', '-q');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  run('config', 'commit.gpgsign', 'false');
  const write = (name, text = 'x') => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  };
  const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
  const has = name => fs.existsSync(path.join(dir, name));
  return { dir, run, write, read, has };
};

test('env example never contains values, comments or multi-line bodies', () => {
  const source = '# note SECRET1\nA=SECRET2\nexport B="line\nSECRET3=abc\nend"\nC=-----BEGIN KEY\nSECRET4=\n-----END KEY\nD=it\'s\nE="SECRET5 \\" x\nSECRET6=1"\nF=1\nG="open\nSECRET7=1';
  const out = env.buildExample(source, null);
  assert.strictEqual(out, 'A=\nB=\nC=\nD=\nE=\nF=\nG=\n');
  assert.strictEqual(env.buildExample(source, 'A=demo\n# B=\nC=\nD=\nE=\nF=\nG='), null);
  assert.strictEqual(env.buildExample('A=1\r\nB=2', 'A=demo\r\n'), 'A=demo\r\nB=\r\n');
  assert.deepStrictEqual(env.missingKeys('A=1', 'A=\nB=\n'), ['B']);
});

test('patterns follow gitignore and the guard regex agrees', () => {
  const cases = [
    ['.env', '.env', true], ['.env', 'a/b/.env', true], ['.env', '.env.local', false], ['*.pem', 'a/x.pem', true],
    ['/x', 'a/x', false], ['x/', 'a/x/f', true], ['x/', 'x', false], ['a/b', 'c/a/b', false],
    ['**/b', 'c/a/b', true], ['x', 'x/y/z', true], ['a?c', 'abc', true], ['*.py[cod]', 'a/m.pyc', true]
  ];
  cases.forEach(([rule, file, want]) => {
    assert.strictEqual(p.compile(rule)(file), want, `${rule} ${file}`);
    assert.strictEqual(new RegExp(p.toRegex(rule)).test(file), want, `regex ${rule} ${file}`);
  });
  assert.deepStrictEqual(p.normalize(['*.{pem,key}', '!x', '', 3, '.env', '.env']), ['*.pem', '*.key', '.env']);
});

test('cleanup only removes rules that cannot matter', () => {
  assert.strictEqual(p.cleanup('a\n# c\na\n*.log\nx.log\nb\nb/\n').content, '# c\na\n*.log\nb\n');
  assert.strictEqual(p.cleanup('*.log\n!x.log\nx.log\n').removed.length, 0);
  assert.strictEqual(p.cleanup('a\n!a\na\n').content, '!a\na\n');
});

test('literal rules match odd names in real git', async t => {
  const r = repo(t);
  // Windows does not allow * in file names.
  for (const name of ['a[1].txt', '#x', '!y', 'sp ace.txt', ...(process.platform === 'win32' ? [] : ['st*r'])]) {
    r.write(name);
    r.write('.gitignore', p.literalRule(name, false) + '\n');
    assert.ok(git.isIgnored((await git.checkIgnore(r.dir, [name])).get(name)), name);
  }
});

test('scan finds nested files, and is stable when repeated', async t => {
  const r = repo(t);
  r.write('packages/api/.env');
  r.write('node_modules/x/i.js');
  r.write('.gitignore', 'dist');
  const options = { array: ['.env', 'node_modules', '*.pem'] };
  assert.deepStrictEqual((await scanFolder(r.dir, options)).added, ['.env', 'node_modules']);
  assert.strictEqual(r.read('.gitignore'), 'dist\n.env\nnode_modules\n');
  const again = await scanFolder(r.dir, options);
  assert.deepStrictEqual([again.added, again.exposed], [[], []]);
});

test('scan respects equivalent rules, negation, undo and non-repositories', async t => {
  const r = repo(t);
  r.write('node_modules/x');
  r.write('.env.test');
  r.write('key.pem');
  r.write('.gitignore', '/node_modules/\n.env*\n!.env.test\n');
  const result = await scanFolder(r.dir, { array: ['node_modules', '.env*', '.env.test', '*.pem'], suppressed: ['*.pem'] });
  assert.deepStrictEqual(result.added, []);
  assert.deepStrictEqual(result.exposed, ['key.pem']);
  assert.strictEqual(await scanFolder(path.join(r.dir, 'node_modules'), { array: [] }), null);
});

test('tracked files are reported, and stop tracking keeps the file', async t => {
  const r = repo(t);
  r.write('.env', 'A=1');
  r.run('add', '-A');
  r.run('commit', '-qm', 'x');
  const result = await scanFolder(r.dir, { array: ['.env'] });
  assert.deepStrictEqual([result.added, result.tracked], [['.env'], ['.env']]);
  await git.stopTracking(r.dir, result.tracked);
  assert.ok(r.has('.env'));
  assert.deepStrictEqual((await scanFolder(r.dir, { array: ['.env'] })).tracked, []);
});

test('env example and extra ignore files', async t => {
  const r = repo(t);
  r.write('api/.env', 'A=1\n');
  r.write('.dockerignore', 'dist\n');
  const options = { array: ['.env'], updateEnvExample: true, additionalFiles: ['.dockerignore', '.npmignore', '../evil'] };
  await scanFolder(r.dir, options);
  await scanFolder(r.dir, options);
  assert.strictEqual(r.read('api/.env.example'), 'A=\n');
  assert.strictEqual(r.read('.dockerignore'), 'dist\n**/.env\n');
  assert.ok(!r.has('.npmignore'));
});

test('AI ignore files are created when needed, and undo is per file', async t => {
  const r = repo(t);
  const options = { array: ['.env', '*.pem'], aiFiles: ['.cursorignore', '.aiexclude', '../evil', '.gitignore'] };
  assert.deepStrictEqual((await scanFolder(r.dir, options)).extras, []);
  assert.ok(!r.has('.cursorignore'), 'nothing on the list exists yet');
  r.write('.env', 'A=1\n');
  const result = await scanFolder(r.dir, options);
  assert.deepStrictEqual(result.extras.map(e => `${e.name}:${e.rule}`), ['.cursorignore:.env', '.aiexclude:.env']);
  assert.strictEqual(r.read('.cursorignore'), '.env\n');
  const repeat = await scanFolder(r.dir, options);
  assert.deepStrictEqual(repeat.extras, [], 'stable when repeated');
  assert.deepStrictEqual(repeat.safe, ['.env']);
  fs.unlinkSync(path.join(r.dir, '.aiexclude'));
  const again = await scanFolder(r.dir, { ...options, suppressedExtra: ['.aiexclude:.env'] });
  assert.deepStrictEqual(again.extras, []);
  assert.ok(!r.has('.aiexclude') && r.read('.gitignore') === '.env\n');
});

test('hidden ranges cover values and keys, never names', () => {
  const text = `# KEY=comment\nexport API_KEY="abc"\nEMPTY=\nMULTI="one\ntwo"\nAFTER=1\nPORT: 80`;
  const pick = (t, file) => hiddenRanges(t, file).map(r => t.split('\n')[r.line].slice(r.start, r.end));
  assert.deepStrictEqual(pick(text, '/x/.env.local'), ['"abc"', '"one', 'two"', '1', '80']);
  assert.deepStrictEqual(pick(text, '/x/notes.txt'), []);
  assert.deepStrictEqual(pick(`const t = '${TOKEN}'`, 'a.js'), [TOKEN]);
  const pem = '-----BEGIN PRIVATE KEY-----\nFAKEBODY\n-----END PRIVATE KEY-----'; // ignoreit:allow (fake key)
  assert.deepStrictEqual(pick(pem, 'id.pem'), ['FAKEBODY']);
  assert.deepStrictEqual(pick(`TOKEN=${TOKEN}`, '.env'), [TOKEN], 'overlaps are merged');
  assert.deepStrictEqual(hiddenRanges(`TOKEN=${TOKEN}\nA=1`, '.env').map(r => r.secret), [true, false]);
});

test('values are hidden in credential files, config secrets and URLs, but not in ordinary settings', () => {
  const pick = (t, file, options) => hiddenRanges(t, file, options).map(r => t.split('\n')[r.line].slice(r.start, r.end));
  const yaml = 'db:\n  host: localhost\n  password: FakePassw0rd\n  password_file: /run/x\nmax_tokens: 100\nauthor: Ada\ntoken: ${TOKEN}';
  assert.deepStrictEqual(pick(yaml, '/app/config.yml'), ['FakePassw0rd']);
  assert.deepStrictEqual(pick('{\n  "author": "Ada",\n  "apiKey": "fake"\n}', '/app/package.json'), ['"fake"']);
  assert.deepStrictEqual(pick('const password = "x"; // code is left to the scanner', '/app/a.js'), []);
  assert.deepStrictEqual(pick('const url = "postgres://admin:fakepass@db/app";', '/app/a.js'), ['fakepass']);
  assert.deepStrictEqual(pick('[default]\nregion = eu-west-1\naws_secret_access_key = FAKE/key', '/home/me/.aws/credentials'), ['eu-west-1', 'FAKE/key']);
  assert.deepStrictEqual(pick('machine github.com login me password fakepass', '/home/me/.netrc'), ['me', 'fakepass']);
  assert.deepStrictEqual(pick('environment:\n  - DB_PASSWORD=fakepass\n  DB_USER: app', '/app/docker-compose.yml'), ['fakepass']);
  assert.deepStrictEqual(pick('region = eu-west-1', '/home/me/.aws/credentials', { files: [] }), [], 'patterns can be removed');
  assert.deepStrictEqual(pick('a = 1', '/app/my.conf', { files: ['*.conf'] }), ['1'], 'and added');
  assert.deepStrictEqual(pick('FakeTokenOnItsOwnLine', '/app/api.secret'), ['FakeTokenOnItsOwnLine'], 'a bare value is hidden');
  assert.ok(['DB_PASSWORD', 'client_secret', 'apiKey', 'AWS_SECRET_ACCESS_KEY', 'authToken'].every(isSecretName));
  assert.ok(!['author', 'max_tokens', 'tokenizer', 'token_url', 'secretName', 'keyboard'].some(isSecretName));
  assert.deepStrictEqual(require('../package.json').contributes.configuration.properties['ignoreit.hideValuesIn'].default, DEFAULT_FILES);
});

test('history scan finds secrets in deleted files, once, at the commit that added them', async t => {
  const r = repo(t);
  assert.deepStrictEqual(await history.scanHistory(r.dir), [], 'no commits yet');
  r.write('app.js', 'ok\n');
  r.run('add', '.');
  r.run('commit', '-qm', 'one');
  const first = await history.tips(r.dir);
  r.write('.env', `A=1\nGH=${TOKEN}\n`);
  r.run('add', '.');
  r.run('commit', '-qm', 'two');
  const added = r.run('rev-parse', 'HEAD').trim();
  r.write('.env', `GH=${TOKEN}\nB=2\n`);
  r.run('commit', '-qam', 'three');
  r.run('rm', '-q', '.env');
  r.run('commit', '-qm', 'remove');
  const found = await history.scanHistory(r.dir);
  assert.strictEqual(found.length, 1);
  assert.deepStrictEqual([found[0].file, found[0].line, found[0].rule, found[0].commit], ['.env', 2, 'GitHub token', added]);
  assert.ok(!JSON.stringify(found).includes(TOKEN));
  assert.strictEqual((await history.scanHistory(r.dir, { since: await history.tips(r.dir) })).length, 0);
  assert.strictEqual((await history.scanHistory(r.dir, { since: first })).length, 1);
  assert.strictEqual((await history.scanHistory(r.dir, { allow: f => f === '.env' })).length, 0);
  assert.strictEqual(history.merge(found, found).length, 1);
});

test('rule stats say what each rule ignores, keeps and still commits', async t => {
  const r = repo(t);
  r.write('.gitignore', '*.log\n!keep.log\nnode_modules/\nunused\nsecret.txt\n');
  ['a.log', 'b.log', 'keep.log', 'node_modules/x/y.js', 'secret.txt'].forEach(f => r.write(f));
  r.run('add', '-f', 'secret.txt');
  const stats = await ruleStats(r.dir);
  const at = line => stats.get(`.gitignore:${line}`) || null;
  assert.deepStrictEqual(at(1).ignored.sort(), ['a.log', 'b.log']);
  assert.deepStrictEqual(at(2).kept, ['keep.log']);
  assert.deepStrictEqual(at(3).ignored, ['node_modules/']);
  assert.strictEqual(at(4), null);
  assert.deepStrictEqual(at(5).tracked, ['secret.txt']);
  assert.strictEqual(describe(['a/', 'b', 'c']), '1 folder, 2 files');
});

test('revoke pages exist for named keys only', () => {
  assert.strictEqual(revokePage('GitHub token').site, 'GitHub');
  assert.ok(revokePage('GitHub token').url.startsWith('https://'));
  assert.strictEqual(revokePage('hard-coded secret'), null);
});

test('secret scanner', () => {
  const found = scanText(`ok\nx = "${TOKEN}"`);
  assert.deepStrictEqual([found.length, found[0].rule, found[0].line], [1, 'GitHub token', 1]);
  assert.ok(!JSON.stringify(found).includes(TOKEN));
  assert.strictEqual(scanText(TOKEN, [found[0].hash]).length, 0);
  assert.strictEqual(scanText(`${TOKEN} // ignoreit:allow`).length, 0);
  assert.strictEqual(scanText('password = "aaaaaaaaaaaaaaaaaaaaaaaa"\ntoken: "${process.env.SOME_TOKEN_1}"').length, 0);
  assert.strictEqual(scanText('api_key: "' + 'FAKE-not-a' + '-real-key-12345"').length, 1);
});

test('templates skip rules already present', () => {
  const rules = suggest(['package.json'], ['node_modules']).map(s => s.rule);
  assert.ok(rules.includes('coverage/') && !rules.includes('node_modules/'));
});

test('commit guard blocks new secrets only, can be skipped, and uninstalls', async t => {
  const r = repo(t);
  r.write('package.json', '{"type":"module"}');
  r.write('old.js', `${TOKEN}\n`);
  r.run('add', '-A');
  r.run('commit', '-qm', 'before guard');
  assert.strictEqual(guard.isInstalled(r.dir), false);
  await guard.install(r.dir, { allow: ['fixtures/'] });
  assert.strictEqual(guard.isInstalled(r.dir), true);
  r.run('worktree', 'add', '-q', 'wt');
  assert.strictEqual(guard.isInstalled(path.join(r.dir, 'wt')), true);
  r.run('worktree', 'remove', '--force', 'wt');
  const commit = (...extra) => spawnSync('git', ['commit', '-qm', 'x', ...extra], { cwd: r.dir, encoding: 'utf8' });

  r.write('old.js', `${TOKEN}\nfine\n`);
  r.write('fixtures/f.js', TOKEN);
  r.write('.env.example', 'A=');
  r.run('add', '-A');
  assert.strictEqual(commit().status, 0);

  r.write('new file.js', `one\n${TOKEN}`);
  r.write('.env', 'A=1');
  r.run('add', '-A');
  const blocked = commit();
  assert.strictEqual(blocked.status, 1);
  assert.match(blocked.stderr, /new file\.js:2: possible GitHub token/);
  assert.match(blocked.stderr, /\.env: this looks like a secret file/);
  assert.ok(!blocked.stderr.includes(TOKEN));

  assert.strictEqual(commit('--no-verify').status, 0);
  await guard.uninstall(r.dir);
  r.write('c.js', TOKEN);
  r.run('add', '-A');
  assert.strictEqual(commit().status, 0);
});

test('commit guard runs before an existing hook and husky, and leaves them as they were', async t => {
  const r = repo(t);
  const commit = () => spawnSync('git', ['commit', '-qm', 'x'], { cwd: r.dir, encoding: 'utf8' });
  const theirs = '#!/bin/sh\necho theirs ran >&2\n';
  r.write('.git/hooks/pre-commit', theirs);
  fs.chmodSync(path.join(r.dir, '.git/hooks/pre-commit'), 0o755);
  const result = await guard.install(r.dir);
  assert.deepStrictEqual([result.shared, result.existing], [false, true]);
  assert.strictEqual(guard.isInstalled(r.dir), true);
  await guard.install(r.dir);
  assert.strictEqual(r.read('.git/hooks/pre-commit').split('ignoreit commit guard end').length, 2, 'installing twice adds it once');
  r.write('a.js', 'ok');
  r.run('add', '-A');
  const ok = commit();
  assert.strictEqual(ok.status, 0);
  assert.match(ok.stderr, /theirs ran/);
  r.write('b.js', TOKEN);
  r.run('add', '-A');
  const blocked = commit();
  assert.strictEqual(blocked.status, 1);
  assert.match(blocked.stderr, /possible GitHub token/);
  await guard.uninstall(r.dir);
  assert.strictEqual(r.read('.git/hooks/pre-commit'), theirs);
  assert.strictEqual(guard.isInstalled(r.dir), false);

  fs.rmSync(path.join(r.dir, '.git/hooks/pre-commit'));
  r.run('reset', '-q');
  r.write('.husky/_/pre-commit', '#!/usr/bin/env sh\nsh -e .husky/pre-commit\n');
  fs.chmodSync(path.join(r.dir, '.husky/_/pre-commit'), 0o755);
  r.run('config', 'core.hooksPath', '.husky/_');
  const husky = await guard.install(r.dir);
  assert.deepStrictEqual([husky.where, husky.shared], ['.husky/pre-commit', true]);
  assert.ok(!r.read('.husky/pre-commit').includes(process.execPath), 'a shared hook has no local paths');
  r.run('add', '-A');
  assert.strictEqual(commit().status, 1);
  await guard.uninstall(r.dir);
  assert.ok(!r.has('.husky/pre-commit'), 'a hook ignoreit created is removed');

  r.write('.husky/pre-commit', 'npm test\n');
  await guard.install(r.dir);
  assert.ok(r.read('.husky/pre-commit').startsWith('# ignoreit commit guard\n'));
  await guard.uninstall(r.dir);
  assert.strictEqual(r.read('.husky/pre-commit'), 'npm test\n', 'a hook without a #! line gets none');

  r.write('.githooks/pre-commit', '#!/usr/bin/env python3\nprint(1)\n');
  r.run('config', 'core.hooksPath', '.githooks');
  await assert.rejects(guard.install(r.dir), /not a shell script/);
  r.run('config', 'core.hooksPath', path.join(os.tmpdir(), 'elsewhere'));
  await assert.rejects(guard.install(r.dir), /outside the project/);
});

test('a guard from an older version is found and removed', async t => {
  const r = repo(t);
  r.write('.git/hooks/pre-commit', '#!/bin/sh\n# ignoreit commit guard\nrunner=x\nexit 0\n');
  assert.strictEqual(guard.isInstalled(r.dir), true);
  await guard.uninstall(r.dir);
  assert.ok(!r.has('.git/hooks/pre-commit'));
});

test('.env names missing from .env.example are listed, never values', async t => {
  const r = repo(t);
  r.write('.env', `A=1\nSECRET=${TOKEN}\n# B=2\n`);
  r.write('.env.example', 'A=\n# OLD=\n');
  assert.deepStrictEqual(env.undocumented(r.read('.env'), r.read('.env.example')), ['SECRET']);
  const result = await scanFolder(r.dir, { array: ['.env'] });
  assert.deepStrictEqual(result.extra.map(e => e.keys), [['SECRET']]);
  assert.ok(!JSON.stringify(result.extra).includes(TOKEN));
  const synced = await scanFolder(r.dir, { array: ['.env'], updateEnvExample: true });
  assert.deepStrictEqual(synced.extra, [], 'nothing to report when .env.example is kept up to date');
});

test('files on the list that a build would still pack', t => {
  const r = repo(t);
  const { shipped } = require('../src/ship');
  const list = [{ pattern: '.env', files: ['.env', 'api/.env'] }];
  r.write('package.json', JSON.stringify({ name: 'x' }));
  assert.deepStrictEqual(shipped(r.dir, list), [], 'npm uses .gitignore while there is no .npmignore');
  r.write('.npmignore', 'test/\n');
  assert.deepStrictEqual(shipped(r.dir, list)[0].files, ['.env', 'api/.env']);
  r.write('.npmignore', 'test/\n.env\n');
  assert.deepStrictEqual(shipped(r.dir, list), []);
  r.write('Dockerfile', 'FROM node');
  assert.strictEqual(shipped(r.dir, list)[0].name, '.dockerignore');
  r.write('.dockerignore', '.env\n');
  assert.deepStrictEqual(shipped(r.dir, list)[0].files, ['api/.env'], '.dockerignore names match at the root only');
  r.write('.dockerignore', `${p.translate('.dockerignore', '.env')}\n`);
  assert.deepStrictEqual(shipped(r.dir, list), []);
  r.write('.dockerignore', '**/.env\n!api/.env\n');
  assert.deepStrictEqual(shipped(r.dir, list)[0].files, ['api/.env']);
  r.write('package.json', JSON.stringify({ name: 'x', files: ['dist'], engines: { vscode: '^1.80.0' } }));
  r.write('.dockerignore', '**/.env\n');
  assert.deepStrictEqual(shipped(r.dir, list), [], 'a files list in package.json decides what is packed');
});

test('builds in subfolders and compose contexts are checked from their own folder', t => {
  const r = repo(t);
  const { shipped } = require('../src/ship');
  const files = ['api/Dockerfile', 'compose.yaml', 'web/src/x.js', 'node_modules/a/Dockerfile'];
  const list = [{ pattern: '.env', files: ['.env', 'api/.env', 'web/.env'] }, { pattern: '/api/keys/', files: ['api/keys/'] }];
  r.write('api/Dockerfile', 'FROM node');
  r.write('compose.yaml', 'services:\n  web:\n    build:\n      context: ./web  # app\n  db:\n    image: postgres\n');
  r.write('web/src/x.js', '');
  const found = shipped(r.dir, list, files);
  assert.deepStrictEqual(found.map(f => [f.name, f.files]), [['api/.dockerignore', ['api/.env', 'api/keys/']], ['web/.dockerignore', ['web/.env']]]);
  assert.deepStrictEqual(found[0].rules, { '.env': ['**/.env'], '/api/keys/': ['keys'] });
  r.write('api/.dockerignore', '**/.env\nkeys\n');
  r.write('web/.dockerignore', '**/.env\n');
  assert.deepStrictEqual(shipped(r.dir, list, files), []);
});

test('staged secrets are found and can be unstaged', async t => {
  const r = repo(t);
  const { scanStaged, unstage } = require('../src/staged');
  r.write('a.js', 'const a = 1;\n');
  r.run('add', 'a.js');
  r.run('commit', '-qm', 'first');
  r.write('a.js', `const a = 1;\nconst token = "${TOKEN}";\n`);
  r.write('.env', 'A=1\n');
  r.write('ok.js', '+++ not a header\n');
  r.run('add', '-f', 'a.js', '.env', 'ok.js');
  const found = await scanStaged(r.dir);
  assert.deepStrictEqual(found.map(f => [f.file, f.line, f.rule]), [['.env', 0, 'secret file'], ['a.js', 2, 'GitHub token']]);
  assert.ok(!JSON.stringify(found).includes(TOKEN));
  assert.deepStrictEqual(await scanStaged(r.dir, { allow: f => f === 'a.js' }), [found[0]]);
  await unstage(r.dir, ['a.js', '.env']);
  assert.deepStrictEqual(await scanStaged(r.dir), []);
  assert.ok(r.read('a.js').includes(TOKEN), 'changes stay on disk');
});

test('moving a secret to .env picks a name and a reference', () => {
  const m = require('../src/move');
  const at = (text, lang, rule = 'GitHub token') => {
    const start = text.indexOf(TOKEN);
    const name = m.envName(text, start, rule);
    const edit = m.replacement(text, start, start + TOKEN.length, lang, name);
    return [name, edit && text.slice(0, edit.start) + edit.text + text.slice(edit.end)];
  };
  assert.deepStrictEqual(at(`const stripeKey = "${TOKEN}";`, 'javascript'), ['STRIPE_KEY', 'const stripeKey = process.env.STRIPE_KEY;']);
  assert.deepStrictEqual(at(`  token: '${TOKEN}',`, 'typescript'), ['GITHUB_TOKEN', '  token: process.env.GITHUB_TOKEN,']);
  assert.deepStrictEqual(at(`h = { Authorization: "Bearer ${TOKEN}" }`, 'javascript'), ['GITHUB_TOKEN', 'h = { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }']);
  assert.deepStrictEqual(at(`api_key = "${TOKEN}"`, 'python'), ['API_KEY', 'api_key = os.environ["API_KEY"]']);
  assert.deepStrictEqual(at(`url = "https://x/?k=${TOKEN}"`, 'python'), ['GITHUB_TOKEN', `url = f"https://x/?k={os.environ['GITHUB_TOKEN']}"`]);
  assert.deepStrictEqual(at(`  password: ${TOKEN}`, 'yaml'), ['PASSWORD', '  password: ${PASSWORD}']);
  assert.deepStrictEqual(at(`x := "${TOKEN}"`, 'go'), ['GITHUB_TOKEN', 'x := os.Getenv("GITHUB_TOKEN")']);
  assert.deepStrictEqual(at(`s = "${TOKEN}"`, 'plaintext'), ['GITHUB_TOKEN', null]);
  assert.strictEqual(m.needsImport('python', 'import sys, os\n'), false);
  assert.strictEqual(m.needsImport('python', 'from os import environ\n'), true);
  assert.strictEqual(m.envLine('A', 'abc'), 'A=abc');
  assert.strictEqual(m.envLine('B', 'a b'), "B='a b'");
  assert.strictEqual(m.envLine('C', "it's"), 'C="it\'s"');
  assert.strictEqual(m.envLine('D', 'a\'b"c'), null, 'no quoting keeps both kinds of quotes in every .env reader');
  assert.strictEqual(m.envLine('E', "a'$b"), null);
  assert.deepStrictEqual(at(`$token = "${TOKEN}"`, 'powershell'), ['GITHUB_TOKEN', '$token = $env:GITHUB_TOKEN']);
  assert.deepStrictEqual(at(`API_TOKEN = ${TOKEN}`, 'makefile'), ['API_TOKEN', 'API_TOKEN = ${API_TOKEN}']);
  assert.deepStrictEqual(at(`github.token=${TOKEN}`, 'properties'), ['GITHUB_TOKEN', 'github.token=${GITHUB_TOKEN}']);
  assert.deepStrictEqual(at(`  key: '${TOKEN}'`, 'yaml'), ['GITHUB_TOKEN', "  key: '${GITHUB_TOKEN}'"]);
  assert.deepStrictEqual(at(`curl -H 'Bearer ${TOKEN}'`, 'shellscript'), ['GITHUB_TOKEN', 'curl -H "Bearer ${GITHUB_TOKEN}"']);
  assert.deepStrictEqual(at(`{"token": "${TOKEN}"}`, 'json'), ['GITHUB_TOKEN', null]);
});

test('secrets in workflows, launch.json and tasks.json', () => {
  const l = require('../src/launch');
  assert.deepStrictEqual(['.github/workflows/ci.yml', 'a/.github/workflows/x.yaml', '.vscode/launch.json', '.vscode/tasks.json', 'src/ci.yml'].map(l.kindOf),
    ['workflow', 'workflow', 'launch', 'tasks', null]);
  assert.strictEqual(l.secretName('GITHUB_TOKEN'), 'GH_TOKEN', 'GitHub refuses names starting with GITHUB_');
  assert.strictEqual(l.secretName('api-key'), 'API_KEY');

  const launch = `{
  // comments stay
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Run",
      "type": "node",
      "env": { "PORT": "3000", "API_TOKEN": "${TOKEN}" }
    }
  ]
}
`;
  const entry = l.envEntry(launch, launch.indexOf(TOKEN) + 3);
  assert.deepStrictEqual(entry, { path: ['configurations', 0], name: 'API_TOKEN', value: TOKEN, envFile: null });
  const after = l.withoutEntry(launch, entry, '${workspaceFolder}/.env');
  assert.ok(!after.includes(TOKEN));
  assert.ok(after.includes('// comments stay') && after.includes('"PORT": "3000"'));
  assert.match(after, /"envFile": "\$\{workspaceFolder\}\/\.env"/);
  assert.strictEqual(l.envEntry(launch, launch.indexOf('Run')), null, 'only values in env can be moved');
  const withFile = launch.replace('"type": "node",', '"type": "node",\n      "envFile": "${workspaceFolder}/.env",');
  const kept = l.withoutEntry(withFile, l.envEntry(withFile, withFile.indexOf(TOKEN)), 'x');
  assert.strictEqual(kept.split('envFile').length, 2, 'an existing envFile is kept');
});

test('the fix guide never shows the value, and asks to revoke only after a commit', () => {
  const g = require('../src/guide');
  const base = { kind: 'workflow', rule: 'GitHub token', name: 'GH_TOKEN', file: '.github/workflows/ci.yml', revokeSite: 'GitHub', secretsUrl: null, nonce: 'n', cspSource: 'x' };
  const fresh = g.guideHtml({ ...base, committed: false });
  const old = g.guideHtml({ ...base, committed: true });
  assert.ok(!fresh.includes('Revoke') && old.includes('Revoke at GitHub'));
  assert.ok(!old.includes(TOKEN) && old.includes('${{ secrets.GH_TOKEN }}'));
  assert.ok(g.STORES.every(([name]) => old.includes(name)));
  assert.ok(!g.guideHtml({ ...base, name: '"><script>x</script>', committed: false }).includes('"><script>x'));
  assert.ok(g.guideHtml({ ...base, kind: 'tasks', committed: false }).includes('tasks.json'));
  assert.strictEqual(g.secretsPage('git@github.com:me/app.git'), 'https://github.com/me/app/settings/secrets/actions/new');
  assert.strictEqual(g.secretsPage('https://github.com/me/app'), 'https://github.com/me/app/settings/secrets/actions/new');
  assert.strictEqual(g.secretsPage('https://gitlab.com/me/app.git'), null);
  assert.match(g.checkName('GITHUB_X'), /GITHUB_/);
  assert.strictEqual(g.checkName('GH_TOKEN'), null);
});

test('a secret counts as committed only once the last commit has it', async t => {
  const r = repo(t);
  const { inHead } = require('../src/staged');
  const { scanText: scan } = require('../src/secrets');
  const text = `token: "${TOKEN}"\n`;
  const { hash } = scan(text)[0];
  r.write('a.yml', text);
  assert.strictEqual(await inHead(r.dir, 'a.yml', hash), false, 'no commits yet');
  r.write('b.txt', 'x');
  r.run('add', 'b.txt');
  r.run('commit', '-qm', 'first');
  assert.strictEqual(await inHead(r.dir, 'a.yml', hash), false, 'not committed');
  r.run('add', 'a.yml');
  r.run('commit', '-qm', 'second');
  assert.strictEqual(await inHead(r.dir, 'a.yml', hash), true);
});

test('on/off options are one checkbox group, and the old settings still work', () => {
  const { DEFAULTS, resolve } = require('../src/features');
  const props = require('../package.json').contributes.configuration.properties;
  const group = props['ignoreit.additionalFeatures'];
  assert.strictEqual(group.additionalProperties, false);
  assert.deepStrictEqual(group.default, DEFAULTS);
  Object.entries(group.properties).forEach(([name, p]) => {
    assert.strictEqual(p.type, 'boolean', 'checkboxes need every option to be on/off');
    assert.strictEqual(p.default, DEFAULTS[name]);
    // Options added in 7.10.0 or later never had a separate setting.
    if (!['findRandomStrings', 'alertNewSecrets', 'blockAiAgents', 'followScreenSharing'].includes(name)) {
      assert.ok(props[`ignoreit.${name}`].markdownDeprecationMessage, `ignoreit.${name} points to the new place`);
    }
  });
  const shown = Object.entries(props).filter(([, p]) => !p.markdownDeprecationMessage).map(([k]) => k);
  assert.strictEqual(shown.length, 8);

  assert.strictEqual(resolve({}, {}, 'statusBar'), true, 'default');
  assert.strictEqual(resolve({}, { globalValue: false }, 'statusBar'), false, 'the old setting still works');
  assert.strictEqual(resolve({ globalValue: { statusBar: true } }, { globalValue: false }, 'statusBar'), true, 'the new one wins in the same scope');
  assert.strictEqual(resolve({ globalValue: { checkStaged: true } }, { workspaceFolderValue: false }, 'checkStaged'), false, 'a project beats the user');
  assert.strictEqual(resolve({ workspaceFolderValue: { checkStaged: false }, globalValue: { statusBar: false } }, {}, 'statusBar'), false,
    'user and project groups combine, option by option');
});

test('help links never carry anything but versions', () => {
  const { issueUrl } = require('../src/help');
  const url = issueUrl('problem', { version: '7.9.0', vscode: '1.99.0', os: 'Darwin 25.0' });
  assert.match(url, /^https:\/\/github\.com\/marcdomain\/ignoreit\/issues\/new\?/);
  const body = decodeURIComponent(url.split('body=')[1]);
  assert.match(body, /ignoreit 7\.9\.0 · VS Code 1\.99\.0 · Darwin 25\.0/);
  assert.match(decodeURIComponent(issueUrl('idea', { version: '7.9.0' })), /title=Idea: /);
  const pkg = require('../package.json');
  assert.ok(!pkg.bugs.url.includes('.git') && !pkg.homepage.includes('.git'));
});

test('replacing a .env value changes only that line, keeps export and line endings, and can be undone', () => {
  const text = 'A=1\r\nexport TOKEN=old-value\r\nB=2\r\n';
  const out = env.replaceValue(text, 'TOKEN', 'TOKEN=new-value');
  assert.strictEqual(out.text, 'A=1\r\nexport TOKEN=new-value\r\nB=2\r\n');
  assert.strictEqual(out.old, 'export TOKEN=old-value');
  assert.strictEqual(env.replaceValue(out.text, 'TOKEN', 'TOKEN=old-value').text, text);
  assert.strictEqual(env.replaceValue('A=1\n', 'TOKEN', 'TOKEN=x'), null);
  // The last line wins, like the value a loader reads.
  assert.strictEqual(env.replaceValue('T=a\nT=b\n', 'T', 'T=c').text, 'T=a\nT=c\n');
  assert.strictEqual(env.replaceValue('TOKEN_2=a\n', 'TOKEN', 'TOKEN=c'), null);
});

test('moving a secret works in each language: imports, constants and the .env hint', () => {
  const m = require('../src/move');
  const at = (text, lang) => {
    const start = text.indexOf(TOKEN);
    const edit = m.replacement(text, start, start + TOKEN.length, lang, 'API_KEY');
    return edit && text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  };
  // Every language gets its own way to read the variable.
  const cases = {
    javascript: 'process.env.API_KEY', python: 'os.environ["API_KEY"]', ruby: 'ENV["API_KEY"]', go: 'os.Getenv("API_KEY")',
    java: 'System.getenv("API_KEY")', kotlin: 'System.getenv("API_KEY")', scala: 'sys.env("API_KEY")',
    csharp: 'System.Environment.GetEnvironmentVariable("API_KEY")', php: "getenv('API_KEY')",
    rust: '&std::env::var("API_KEY").unwrap_or_default()', powershell: '$env:API_KEY', perl: '$ENV{API_KEY}',
    lua: 'os.getenv("API_KEY")', r: 'Sys.getenv("API_KEY")', elixir: 'System.get_env("API_KEY")', dart: "Platform.environment['API_KEY']"
  };
  for (const [lang, ref] of Object.entries(cases)) assert.strictEqual(at(`x = "${TOKEN}"`, lang), `x = ${ref}`, lang);

  // Go needs import "os", after the package line.
  const go = 'package main\n\nimport (\n\t"fmt"\n)\n';
  assert.strictEqual(m.needsImport('go', go), true);
  assert.strictEqual(m.needsImport('go', 'package main\nimport (\n\t"fmt"\n\t"os"\n)\n'), false);
  assert.strictEqual(m.needsImport('go', 'package main\nimport "os"\n'), false);
  assert.strictEqual(m.importLine('go', go), '\t"os"\n');
  assert.strictEqual(m.importAt('go', go), 3, 'inside the import block');
  assert.strictEqual(m.importLine('go', 'package main\n\nfunc main() {}\n'), '\nimport "os"\n');
  assert.strictEqual(m.importAt('go', 'package main\n\nfunc main() {}\n'), 1);
  assert.strictEqual(m.importAt('python', '#!/usr/bin/env python\nx = 1\n'), 1);
  assert.strictEqual(m.needsImport('dart', "import 'dart:io';\n"), false);
  assert.strictEqual(m.needsImport('java', ''), false);

  // A constant is fixed at build time, so it can't read .env.
  const c = (lang, text, before) => m.inConstant(lang, text, text.indexOf(TOKEN), before);
  assert.strictEqual(c('go', `const key = "${TOKEN}"`), true);
  assert.strictEqual(c('go', `\tkey = "${TOKEN}"`, 'package main\nconst (\n'), true);
  assert.strictEqual(c('go', `\tkey := "${TOKEN}"`, 'package main\nconst (\n\ta = 1\n)\nfunc main() {\n'), false);
  assert.strictEqual(c('rust', `pub const KEY: &str = "${TOKEN}";`), true);
  assert.strictEqual(c('rust', `static KEY: &str = "${TOKEN}";`), true);
  assert.strictEqual(c('rust', `let key = "${TOKEN}";`), false);
  assert.strictEqual(c('kotlin', `const val KEY = "${TOKEN}"`), true);
  assert.strictEqual(c('kotlin', `val key = "${TOKEN}"`), false);
  assert.strictEqual(c('csharp', `const string Key = "${TOKEN}";`), true);
  assert.strictEqual(c('dart', `const key = '${TOKEN}';`), true);
  assert.strictEqual(c('java', `static final String KEY = "${TOKEN}";`), false);
  assert.strictEqual(c('javascript', `const key = "${TOKEN}";`), false, 'a JS const can read process.env');

  assert.match(m.loadHint('python'), /python-dotenv/);
  assert.match(m.loadHint('go'), /godotenv/);
  assert.match(m.loadHint('typescript'), /dotenv or node --env-file/);
  assert.match(m.loadHint('yaml'), /Whatever runs this file/);
});

test('the protected view never receives a value, and covers the same files as package.json', () => {
  const { rows, entryEnd, PROTECTED } = require('../src/protect');
  const { hiddenRanges } = require('../src/mask');
  const text = `# keys\nexport API_TOKEN=${TOKEN}\nDB_URL=postgres://admin:pa55word@db/app\nPLAIN=hello world\nMULTI="line one\nline two"\n`;
  const out = rows(text, hiddenRanges(text, '.env'), '.env');
  const sent = JSON.stringify(out);
  for (const value of [TOKEN, 'pa55word', 'hello world', 'line one', 'line two']) assert.ok(!sent.includes(value), `${value} is not sent`);
  assert.deepStrictEqual(out[1].parts, [{ text: 'export API_TOKEN=' }, { hidden: '1:17', secret: true }]);
  assert.deepStrictEqual(out.map(r => r.name), [null, 'API_TOKEN', 'DB_URL', 'PLAIN', 'MULTI', null, null]);
  assert.strictEqual(out[0].parts[0].text, '# keys', 'comments without a key stay readable');
  const lines = text.split('\n');
  assert.strictEqual(entryEnd(lines, 4), 5, 'a quoted value over two lines is deleted whole');
  assert.strictEqual(entryEnd(lines, 1), 1);
  // A key in a comment is hidden too.
  const commented = rows(`# old: ${TOKEN}\n`, hiddenRanges(`# old: ${TOKEN}\n`, '.env'), '.env');
  assert.ok(!JSON.stringify(commented).includes(TOKEN));
  // Code files get no variable names.
  assert.strictEqual(rows('A=1', [], 'src/a.js')[0].name, null);
  const pkg = require('../package.json');
  assert.deepStrictEqual(pkg.contributes.customEditors[0].selector, [{ filenamePattern: `{${PROTECTED.join(',')}}` }]);
  assert.ok(pkg.activationEvents.includes('onCustomEditor:ignoreit.protected'));
  const { isProtected } = require('../src/protect');
  for (const f of ['.env', 'app/.env.local', 'prod.env', '.envrc', 'C:\\app\\.npmrc', 'infra/main.tfvars', 'secrets.yaml', 'server.pem']) assert.ok(isProtected(f), f);
  for (const f of ['index.js', 'environment.ts', 'env.go', 'README.md']) assert.ok(!isProtected(f), f);
});

test('.npmrc auth lines are hidden even though they start with //', () => {
  const { hiddenRanges } = require('../src/mask');
  const text = '//registry.npmjs.org/:_authToken=0f3c2a9e-legacy-token\n// a real comment\nregistry=https://registry.npmjs.org/\n';
  const ranges = hiddenRanges(text, '.npmrc');
  const line0 = text.split('\n')[0];
  assert.deepStrictEqual(ranges.filter(r => r.line === 0).map(r => line0.slice(r.start, r.end)), ['0f3c2a9e-legacy-token']);
  assert.ok(!ranges.some(r => r.line === 1), 'comments stay readable');
  // Outside credential files, only auth-named keys on such lines are hidden.
  assert.strictEqual(hiddenRanges('//host/:always-auth=true\n', 'config').length, 0);
  assert.strictEqual(hiddenRanges('//host/:_password=c2VjcmV0\n', 'config').length, 1);
});
