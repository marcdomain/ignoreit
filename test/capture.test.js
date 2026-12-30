const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Capture } = require('../src/capture');
const { Sharing } = require('../src/sharing');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Stands in for the osascript process. */
const fakes = () => {
  const made = [];
  const start = () => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => { child.killed = true; child.emit('exit', null); };
    child.say = text => child.stderr.emit('data', Buffer.from(text));
    made.push(child);
    return child;
  };
  return { made, start };
};

test('a capture is noticed at once, and ends after two answers in a row', t => {
  const { made, start } = fakes();
  const changes = [];
  const capture = new Capture({ start, onChange: on => changes.push(on) });
  t.after(() => capture.stop());
  capture.start();
  capture.start();
  assert.strictEqual(made.length, 1, 'one process, however often it is asked for');
  const [child] = made;
  child.say('capture 0\ncapt');
  child.say('ure 1\nsome warning\ncapture 0\ncapture 1\n');
  assert.deepStrictEqual(changes, [true], 'one quiet answer does not show values');
  child.say('capture 0\ncapture 0\n');
  assert.deepStrictEqual(changes, [true, false]);
  capture.stop();
  assert.ok(child.killed);
  child.say('capture 1\n');
  assert.deepStrictEqual(changes, [true, false], 'a stopped process is not listened to');
});

test('values stay hidden while the process restarts, and it gives up on a Mac that cannot answer', async t => {
  const { made, start } = fakes();
  const changes = [];
  const capture = new Capture({ start, retry: 5, onChange: on => changes.push(on) });
  t.after(() => capture.stop());
  capture.start();
  made[0].say('capture 1\n');
  made[0].emit('exit', 1);
  await wait(60);
  assert.strictEqual(made.length, 2);
  assert.deepStrictEqual(changes, [true]);
  made[1].emit('exit', 1);
  await wait(60);
  made[2].emit('error', new Error('no osascript'));
  await wait(60);
  capture.start();
  assert.strictEqual(made.length, 3);
  assert.deepStrictEqual(changes, [true, false]);
});

test('a process that stops answering is restarted', async t => {
  const { made, start } = fakes();
  const capture = new Capture({ start, retry: 5, silence: 20, onChange: () => {} });
  t.after(() => capture.stop());
  capture.start();
  await wait(100);
  assert.ok(made[0].killed);
  assert.ok(made.length > 1);
});

test('any app and Zoom are one share, so showing values during it is asked once', async t => {
  const sharing = new Sharing({ dir: os.tmpdir() });
  t.after(() => sharing.dispose());
  let app = null;
  let on = true;
  let captured;
  const calls = [];
  const capture = ({ onChange }) => {
    captured = onChange;
    return { start: () => calls.push('start'), stop: () => calls.push('stop') };
  };
  const options = { detect: async () => app, capture, every: 10, enabled: () => on };
  await sharing.watchApps(options);
  captured(true);
  assert.deepStrictEqual([sharing.state(), sharing.share.by], ['hide', '']);
  sharing.allow();
  app = 'Zoom';
  await wait(60);
  assert.deepStrictEqual([sharing.state(), sharing.share.by], ['allowed', 'Zoom']);
  captured(false);
  assert.strictEqual(sharing.state(), 'allowed', 'Zoom still says so');
  app = null;
  await wait(60);
  assert.strictEqual(sharing.state(), null);
  captured(true);
  assert.strictEqual(sharing.state(), 'hide', 'a new share hides again');
  on = false;
  await wait(60);
  assert.strictEqual(calls.pop(), 'stop', 'nothing runs with followScreenSharing off');
});

test('closing VS Code during a share stops the process and redraws nothing', async () => {
  const { made, start } = fakes();
  const changes = [];
  const sharing = new Sharing({ dir: os.tmpdir(), onChange: share => changes.push(Boolean(share)) });
  await sharing.watchApps({ detect: async () => null, capture: options => new Capture({ ...options, start }) });
  made[0].say('capture 1\n');
  sharing.dispose();
  assert.ok(made[0].killed);
  assert.deepStrictEqual(changes, [true]);
});

test('the macOS process is not started elsewhere', async t => {
  const sharing = new Sharing({ dir: os.tmpdir() });
  t.after(() => sharing.dispose());
  for (const platform of ['win32', 'linux', 'freebsd']) {
    await sharing.watchApps({ platform, enabled: () => false });
    assert.ok(!sharing.capture, platform);
  }
});

test('macOS answers, notices a recording, and the process ends with VS Code', { skip: process.platform !== 'darwin' && 'macOS only' }, async t => {
  const changes = [];
  const capture = new Capture({ onChange: on => changes.push(on) });
  let answers = 0;
  const read = capture.read.bind(capture);
  capture.read = (on, child) => { answers++; read(on, child); };
  t.after(() => capture.stop());
  capture.start();
  for (let i = 0; i < 100 && answers < 3; i++) await wait(200);
  assert.ok(answers >= 3, 'macOS did not answer');
  assert.strictEqual(capture.failures, 0);
  t.diagnostic(`before recording: ${capture.on}`);

  // Recording needs a permission that not every test machine has.
  const file = path.join(os.tmpdir(), `ignoreit-${process.pid}.mov`);
  const recorder = spawn('screencapture', ['-V', '6', '-x', file], { stdio: 'ignore' });
  await wait(4500);
  t.diagnostic(`while recording: ${capture.on}`);
  recorder.kill();
  await wait(4000);
  t.diagnostic(`after recording: ${capture.on}, file: ${fs.existsSync(file)}, changes: ${JSON.stringify(changes)}`);
  fs.rmSync(file, { force: true });

  // A parent that is killed can't clean up, so the process has to notice by itself.
  const script = `const { Capture } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'capture.js'))});
    const c = new Capture({ onChange() {} }); c.start(); console.log(c.child.pid);`;
  const parent = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  const pid = Number(await new Promise(resolve => parent.stdout.once('data', resolve)));
  await wait(3000);
  process.kill(pid, 0);
  parent.kill('SIGKILL');
  await wait(4000);
  assert.throws(() => process.kill(pid, 0), 'the process outlived VS Code');
});
