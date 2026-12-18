const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { scanText, looksRandom } = require('../src/secrets');
const { hiddenRanges } = require('../src/mask');
const agents = require('../src/agents');
const ai = require('../src/aiText');
const { scanFolder, dropRules } = require('../src/scan');

// Every value here is fake: random characters, built at runtime so secret scanners skip this file.
const RANDOM = 'Qx7fK2pL' + 'm9TzR4vW' + 'b8NcY3hJ';
const TOKEN = 'ghp_' + 'FAKE'.repeat(9);

const repo = t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ignoreit ai-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const write = (name, text = 'x') => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  };
  return { dir, write, read: name => fs.readFileSync(path.join(dir, name), 'utf8') };
};

test('random-looking strings are found only when asked, and never by the commit guard scan', () => {
  const text = `const x = "${RANDOM}";`;
  assert.deepStrictEqual(scanText(text), []);
  const [found] = scanText(text, [], { loose: true });
  assert.strictEqual(found.rule, 'random string');
  assert.strictEqual(found.loose, true);
  assert.strictEqual(text.slice(found.start, found.end), RANDOM);
});

test('random-string check skips ids, hashes, words, base64 text, comments, public keys and lock files', () => {
  const skipped = [
    `const id = "${RANDOM}";`,
    `sha = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"`,
    'const name = "someVeryLongFunctionName2Here";',
    `const label = "my-component-name-v2-large";`,
    `x = "${Buffer.from('hello world, this is plain text 12').toString('base64')}"`,
    `// const x = "${RANDOM}";`,
    `const SERVER_PUBLIC_KEY = "${RANDOM}";`,
    'uuid = "550e8400-e29b-41d4-a716-446655440000"',
    'const _COATRB = "CreateOAuth2TokenRequestBody";',
    'var hexChars = "0123456789abcdefABCDEF";'
  ];
  skipped.forEach(line => assert.deepStrictEqual(scanText(line, [], { loose: true }), [], line));
  assert.deepStrictEqual(scanText(`"x": "${RANDOM}"`, [], { loose: true, file: 'package-lock.json' }), []);
  assert.ok(looksRandom(RANDOM));
  // 20 characters is enough.
  assert.strictEqual(scanText(`const signingKey = "${RANDOM.slice(0, 20)}";`, [], { loose: true }).length, 1);
});

test('random strings are hidden on screen, and shown again once marked not a secret', () => {
  const text = `const x = "${RANDOM}";`;
  assert.strictEqual(hiddenRanges(text, 'a.js').length, 0);
  const [range] = hiddenRanges(text, 'a.js', { loose: true });
  assert.strictEqual(text.slice(range.start, range.end), RANDOM);
  const [{ hash }] = scanText(text, [], { loose: true });
  assert.strictEqual(hiddenRanges(text, 'a.js', { loose: true, dismissed: [hash] }).length, 0);
  // A dismissed key of a known format stays hidden: dismissing only stops the warning.
  const key = `const t = "${TOKEN}";`;
  const [k] = scanText(key);
  assert.strictEqual(hiddenRanges(key, 'a.js', { loose: true, dismissed: [k.hash] }).length, 1);
});

test('redaction removes every value before anything is sent to an AI model', () => {
  const text = [
    `const x = "${RANDOM}";`,
    `const t = "${TOKEN}";`,
    'DB=postgres://admin:pa55word@db/app',
    'password: hunter2isnotsafe',
    `loose ${RANDOM} in a sentence`,
    'keep src/index.js and dist/'
  ].join('\n');
  const out = ai.redact(text);
  [RANDOM, TOKEN, 'pa55word', 'hunter2isnotsafe'].forEach(secret => assert.ok(!out.includes(secret), secret));
  assert.ok(out.includes('keep src/index.js and dist/'));
  assert.strictEqual(ai.redact('A=1\nB=two', '.env'), 'A=<hidden>\nB=<hidden>');
  // Part of the text, as when copying a selection that starts inside a value.
  const part = ai.redact(text, 'a.js', { line: 0, character: 15 }, { line: 0, character: 20 });
  assert.strictEqual(part, '<hidden>');
});

test('AI prompts carry names and shapes, never values', () => {
  const line = `  const x = "${RANDOM}";`;
  const start = line.indexOf(RANDOM);
  const prompt = ai.secretPrompt({ line, start, end: start + RANDOM.length, file: 'src/a.js', language: 'javascript' });
  assert.ok(!prompt.includes(RANDOM));
  assert.ok(prompt.includes('const x = "<VALUE>"'));
  assert.ok(prompt.includes('24 characters: lowercase letters, uppercase letters, digits'));
  assert.ok(!ai.examplePrompt(['STRIPE_SECRET_KEY'], 'stripe').includes('sk_'));
  assert.ok(!ai.leakPrompt({ rule: 'GitHub token', site: 'GitHub' }).includes('ghp_'));
});

test('AI replies are read safely', () => {
  assert.deepStrictEqual(ai.parseJson('Sure!\n```json\n{"secret": false}\n```'), { secret: false });
  assert.deepStrictEqual(ai.parseJson('[{"rule":"dist/"}] done'), [{ rule: 'dist/' }]);
  assert.strictEqual(ai.parseJson('no json here'), null);
  const reply = [{ rule: 'dist/', reason: 'build output' }, { rule: '!keep' }, { rule: 'dist/' }, { rule: 'node_modules/' }, { rule: 'a b' }, { rule: 3 }];
  assert.deepStrictEqual(ai.ignoreSuggestions(reply, ['node_modules/']), [{ rule: 'dist/', reason: 'build output' }]);
  assert.deepStrictEqual(ai.ignoreSuggestions({ not: 'a list' }, []), []);
});

test('.env.example comments go above variables that have none', () => {
  const before = '# Already described\nA=\nB=\nexport C=\n';
  const after = ai.addComments(before, { A: 'nope', B: 'Stripe key, from the dashboard', C: 'line\nbreak' });
  assert.strictEqual(after, '# Already described\nA=\n# Stripe key, from the dashboard\nB=\n# line break\nexport C=\n');
});

test('AI tools are detected from extensions, the editor and project files', t => {
  const { dir, write } = repo(t);
  assert.deepStrictEqual(agents.detect(dir).map(x => x.name), []);
  write('CLAUDE.md', '# notes');
  write('.clinerules', '');
  assert.deepStrictEqual(agents.detect(dir).map(x => x.name), ['Claude Code', 'Cline']);
  const names = agents.detect(dir, { extensions: ['Continue.continue'], appName: 'Cursor' }).map(x => x.name);
  assert.deepStrictEqual(names, ['Claude Code', 'Cursor', 'Cline', 'Continue']);
});

test('Claude Code deny rules use Read() with the patterns at any depth, and keep other settings', () => {
  assert.strictEqual(agents.claudeRule('.env'), 'Read(.env)');
  assert.strictEqual(agents.claudeRule('*.pem'), 'Read(*.pem)');
  assert.strictEqual(agents.claudeRule('secrets/'), 'Read(secrets/**)');
  assert.strictEqual(agents.claudeRule('/config/prod.json'), 'Read(./config/prod.json)');
  const existing = JSON.stringify({ model: 'x', permissions: { allow: ['Bash(npm test)'], deny: ['Read(.env)'] } });
  const result = agents.addClaudeRules(existing, ['Read(.env)', 'Read(*.pem)']);
  assert.deepStrictEqual(result.added, ['Read(*.pem)']);
  assert.deepStrictEqual(JSON.parse(result.content), { model: 'x', permissions: { allow: ['Bash(npm test)'], deny: ['Read(.env)', 'Read(*.pem)'] } });
  assert.strictEqual(agents.addClaudeRules('{ broken', ['Read(.env)']), null);
  const back = agents.removeClaudeRules(result.content, ['Read(*.pem)']);
  assert.deepStrictEqual(JSON.parse(back), JSON.parse(existing));
  assert.strictEqual(agents.removeClaudeRules(JSON.stringify({ permissions: { deny: ['Read(.env)'] } }), ['Read(.env)']), '');
});

test('a scan keeps the list away from detected AI tools, and undo removes it again', async t => {
  const { dir, write, read } = repo(t);
  write('.env', 'A=1');
  write('CLAUDE.md', '# notes');
  write('.roo/rules.md', '');
  const result = await scanFolder(dir, { array: ['.env'], aiFiles: [] });
  assert.deepStrictEqual(result.tools, ['Claude Code', 'Roo Code']);
  assert.deepStrictEqual(JSON.parse(read('.claude/settings.json')), { permissions: { deny: ['Read(.env)'] } });
  assert.strictEqual(read('.rooignore'), '.env\n');
  assert.deepStrictEqual(result.extras.map(e => `${e.name}:${e.rule}`).sort(), ['.claude/settings.json:Read(.env)', '.rooignore:.env']);
  const again = await scanFolder(dir, { array: ['.env'], aiFiles: [] });
  assert.deepStrictEqual(again.extras, []);
  dropRules(path.join(dir, '.claude/settings.json'), ['Read(.env)']);
  assert.ok(!fs.existsSync(path.join(dir, '.claude/settings.json')));
  const off = await scanFolder(dir, { array: ['.env'], aiFiles: [], blockAgents: false, suppressedExtra: ['.rooignore:.env'] });
  assert.deepStrictEqual(off.tools, []);
  assert.ok(!fs.existsSync(path.join(dir, '.claude/settings.json')));
});

test('a Claude Code settings file that is not valid JSON is never overwritten', async t => {
  const { dir, write, read } = repo(t);
  write('.env', 'A=1');
  write('.claude/settings.json', '{ "permissions": { // being edited');
  await scanFolder(dir, { array: ['.env'], aiFiles: [] });
  assert.strictEqual(read('.claude/settings.json'), '{ "permissions": { // being edited');
});

test('files you choose to protect are saved as one editorAssociations entry each, and read back', () => {
  const { associationKey, optedIn, isProtected } = require('../src/protect');
  assert.strictEqual(associationKey('src/config.js'), '**/src/config.js');
  assert.strictEqual(associationKey('src\\win\\config.js'), '**/src/win/config.js');
  const odd = associationKey('src/[id]/key*.js');
  assert.deepStrictEqual(optedIn({ [odd]: 'ignoreit.protected' }), ['src/[id]/key*.js']);
  const associations = { '**/src/config.js': 'ignoreit.protected', '*.md': 'vscode.markdown.preview.editor', '**/x.js': 'other.editor' };
  assert.deepStrictEqual(optedIn(associations), ['src/config.js']);
  assert.deepStrictEqual(optedIn(undefined), []);
  assert.deepStrictEqual(optedIn([{ viewType: 'ignoreit.protected', filenamePattern: '**/a.js' }]), []);
  assert.ok(!isProtected('src/config.js'));
});

test('comments added to a .env.example with Windows line endings keep them', () => {
  const { addComments } = require('../src/aiText');
  const out = addComments('A=\r\nB=\r\n', { A: 'first', B: 'second' });
  assert.strictEqual(out, '# first\r\nA=\r\n# second\r\nB=\r\n');
  assert.strictEqual(addComments('A=\nB=\n', { A: 'x' }), '# x\nA=\nB=\n');
});

test('hiding secrets on screen is on by default, and package.json agrees', () => {
  const { DEFAULTS, resolve } = require('../src/features');
  const pkg = require('../package.json').contributes.configuration.properties;
  assert.strictEqual(DEFAULTS.hideValues, true);
  assert.strictEqual(pkg['ignoreit.additionalFeatures'].properties.hideValues.default, true);
  assert.strictEqual(pkg['ignoreit.additionalFeatures'].default.hideValues, true);
  assert.strictEqual(resolve({ globalValue: { hideValues: true } }, {}, 'hideValues'), true);
  assert.strictEqual(resolve({ globalValue: { hideValues: true }, workspaceValue: { hideValues: false } }, {}, 'hideValues'), false);
  assert.ok(require('../package.json').contributes.commands.some(c => c.command === 'ignoreit.toggleHiding'));
});

test('a screen share file can only hide values, and a share from an app that quit is ignored', () => {
  const { parse } = require('../src/sharing');
  const alive = pid => pid === 1234;
  assert.deepStrictEqual(parse('{"hide":true,"since":1766073600,"by":"Recorder","pid":1234}', alive), { since: '1766073600', by: 'Recorder' });
  assert.strictEqual(parse('{"hide":true,"since":1,"pid":999}', alive), null, 'the app is not running');
  assert.strictEqual(parse('{"hide":false,"pid":1234}', alive), null);
  assert.strictEqual(parse('{"hide":"yes"}', alive), null);
  assert.strictEqual(parse('not json', alive), null);
  assert.deepStrictEqual(parse('{"hide":true}', alive), { since: '', by: '' }, 'no pid: trust the file');
  assert.ok(require('../src/sharing').running(process.pid));
});

test('values hide when a share starts, can be shown during it, and hide again when a new share starts', () => {
  const { Sharing } = require('../src/sharing');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ignoreit-share-'));
  const changes = [];
  const sharing = new Sharing({ dir, onChange: share => changes.push(share && share.since), alive: () => true });
  const write = since => fs.writeFileSync(path.join(dir, 'sharing.json'), JSON.stringify({ hide: true, since, by: 'Recorder', pid: 1 }));
  sharing.check();
  assert.strictEqual(sharing.hides(), false, 'no file, no share');
  write(1); sharing.check();
  assert.strictEqual(sharing.hides(), true);
  sharing.allow();
  assert.strictEqual(sharing.hides(), false, 'you chose to show values');
  write(1); sharing.check();
  assert.strictEqual(sharing.hides(), false, 'the same share rewritten is not a new share');
  write(2); sharing.check();
  assert.strictEqual(sharing.hides(), true, 'a new share hides again');
  fs.rmSync(path.join(dir, 'sharing.json')); sharing.check();
  assert.strictEqual(sharing.hides(), false, 'share ended');
  assert.deepStrictEqual(changes, ['1', '2', null]);
  const { hiding, setSharing } = require('../src/features');
  const config = values => ({ inspect: name => name === 'additionalFeatures' ? { globalValue: values } : {} });
  setSharing(() => 'hide');
  assert.strictEqual(hiding(config({ hideValues: false })), true, 'a share hides values');
  assert.strictEqual(hiding(config({ hideValues: false, followScreenSharing: false })), false, 'unless you turned that off');
  setSharing(() => 'allowed');
  assert.strictEqual(hiding(config({ hideValues: true })), false, 'shown during this share, your setting untouched');
  setSharing(() => null);
  assert.strictEqual(hiding(config({ hideValues: true })), true, 'after the share, your setting decides again');
  assert.strictEqual(hiding(config({ hideValues: false })), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the vscode:// link starts and ends a share in memory, like the file', () => {
  const { Sharing } = require('../src/sharing');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ignoreit-link-'));
  const sharing = new Sharing({ dir, alive: () => true });
  sharing.check();
  sharing.setLink(true);
  assert.strictEqual(sharing.state(), 'hide');
  sharing.allow();
  sharing.setLink(true);
  assert.strictEqual(sharing.state(), 'allowed', 'opening the link again is the same share');
  sharing.setLink(false);
  assert.strictEqual(sharing.state(), null, 'hide=false ends it; it never turns your own hiding off');
  fs.rmSync(dir, { recursive: true, force: true });
});
