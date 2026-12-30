const { test } = require('node:test');
const assert = require('node:assert');
const { execFile } = require('child_process');
const os = require('os');
const { Sharing, sharingApp } = require('../src/sharing');
const { capturing, casting, appName } = require('../src/shareChecks');

const STORE = 'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\graphicsCaptureWithoutBorder';
const filetime = ms => '0x' + ((BigInt(Math.round(ms)) + 11644473600000n) * 10000n).toString(16);
const entry = (key, start, stop) => `${STORE}\\${key}\r\n    LastUsedTimeStart    REG_QWORD    ${start}\r\n    LastUsedTimeStop    REG_QWORD    ${stop}\r\n\r\n`;
const CHROME = 'NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('Windows: an app is capturing while its stop time is 0', () => {
  const now = Date.now();
  const text = stop => `\r\n${STORE}\r\n    Value    REG_SZ    Allow\r\n\r\n${STORE}\\NonPackaged\r\n\r\n${entry('Other_abc', filetime(now - 9000), filetime(now - 8000))}${entry(CHROME, filetime(now), stop)}`;
  assert.deepStrictEqual(capturing(text('0x0')), [{ key: `${STORE}\\${CHROME}`, start: now }]);
  assert.deepStrictEqual(capturing(text(filetime(now))), []);
  assert.deepStrictEqual(capturing(text('0x0'), now + 1000), [], 'left over from before the computer started');
  assert.deepStrictEqual(capturing(''), []);
});

test('Windows: apps are named', () => {
  assert.deepStrictEqual([CHROME, 'NonPackaged\\C:#Users#me#Zoom#bin#Zoom.exe', '5319275A.WhatsAppDesktop_cv1g1gvanyjgm', 'MSTeams_8wekyb3d8bbwe', 'NonPackaged\\D:#x#My Recorder.exe'].map(appName),
    ['Chrome', 'Zoom', 'WhatsApp', 'Teams', 'My Recorder']);
});

test('Windows: no entry means no share, and a check that fails changes nothing', async () => {
  const none = (cmd, args, options, done) => done(Object.assign(new Error('not found'), { code: 1 }), '');
  assert.strictEqual(await sharingApp('win32', none), null);
  await assert.rejects(sharingApp('win32', (cmd, args, options, done) => done(Object.assign(new Error('slow'), { killed: true, code: null }))));
  const second = (cmd, args, options, done) => (args[1].endsWith('Programmatic') ? done(null, entry(CHROME, filetime(Date.now()), '0x0')) : none(cmd, args, options, done));
  assert.strictEqual(await sharingApp('win32', second), 'Chrome');
});

test('Windows: a capture left open by an app that crashed is not a share', async () => {
  const started = Date.now() - 20000;
  const time = ms => String(BigInt(filetime(ms)));
  const share = (processes, key = CHROME) => sharingApp('win32', (cmd, args, options, done) => {
    if (/powershell/.test(cmd)) return processes instanceof Error ? done(processes) : done(null, processes);
    return args[1].endsWith('Programmatic') ? done(null, '') : done(null, entry(key, filetime(started), '0x0'));
  });
  assert.strictEqual(await share('done\r\n'), null, 'it quit');
  assert.strictEqual(await share(`${time(started + 9000)}\r\ndone\r\n`), null, 'it was opened again');
  assert.strictEqual(await share(`${time(started + 9000)}\r\n${time(started - 9000)}\r\ndone\r\n`), 'Chrome', 'still running');
  assert.strictEqual(await share('?\r\ndone\r\n'), 'Chrome', 'its start time is not readable');
  assert.strictEqual(await share(''), 'Chrome', 'no answer');
  assert.strictEqual(await share(new Error('blocked')), 'Chrome', 'PowerShell is not allowed');
  for (const name of ["a'; calc; '", 'a$(calc)', 'a`b', 'a\u2019; calc', 'a"b']) {
    const key = `NonPackaged\\C:#x#${name}.exe`;
    const exec = (cmd, args, options, done) => (/powershell/.test(cmd) ? assert.fail(`ran ${name}`) : done(null, args[1].endsWith('Programmatic') ? '' : entry(key, filetime(started), '0x0')));
    assert.ok(await sharingApp('win32', exec), 'a name that could change the script is never put in it');
  }
  assert.strictEqual(await share('done\r\n', 'MSTeams_8wekyb3d8bbwe'), 'Teams', 'a Store app has no program name to look for');
});

const node = (props, state = 'running') => ({ type: 'PipeWire:Interface:Node', info: { state, props } });
const SCREEN = node({ 'media.class': 'Stream/Output/Video', 'media.name': 'meta-screen-cast-src', 'node.name': 'gnome-shell' });

test('Linux: a screen stream is a share, a camera or sound is not', () => {
  assert.ok(casting([SCREEN]));
  assert.ok(casting([node({ 'media.class': 'Video/Source', 'node.name': 'xdg-desktop-portal-wlr' })]));
  assert.ok(!casting([
    node({ 'media.class': 'Video/Source', 'media.role': 'Camera', 'node.name': 'v4l2_input.usb' }),
    node({ 'media.class': 'Video/Source', 'device.api': 'libcamera', 'node.name': 'cam' }),
    node({ 'media.class': 'Video/Source', 'node.name': 'virtual' }, 'suspended'),
    node({ 'media.class': 'Stream/Input/Video', 'node.name': 'chrome' }),
    node({ 'media.class': 'Stream/Output/Audio', 'node.name': 'music' }),
    { type: 'PipeWire:Interface:Client' }, null
  ]));
});

test('Linux: without PipeWire it looks only now and then, and one failure during a share shows nothing', async () => {
  const seen = {};
  assert.strictEqual(await sharingApp('linux', (cmd, args, options, done) => done(Object.assign(new Error('none'), { code: 'ENOENT' })), seen), null);
  assert.strictEqual(seen.wait, 60000);
  assert.strictEqual(await sharingApp('linux', (cmd, args, options, done) => done(null, JSON.stringify([SCREEN])), seen), true);
  assert.strictEqual(seen.wait, undefined);
  const broken = (cmd, args, options, done) => done(null, '[{');
  await assert.rejects(sharingApp('linux', broken, seen));
  await assert.rejects(sharingApp('linux', broken, seen));
  assert.strictEqual(await sharingApp('linux', broken, seen), null);
});

test('values hide during a share without an app name, and showing them is asked once', async t => {
  const sharing = new Sharing({ dir: os.tmpdir() });
  t.after(() => sharing.dispose());
  let found = true;
  await sharing.watchApps({ detect: async () => { if (found === 'fail') throw new Error('slow'); return found; }, every: 10, platform: 'linux' });
  assert.deepStrictEqual([sharing.state(), sharing.share.by], ['hide', '']);
  sharing.allow();
  found = 'fail';
  await wait(60);
  assert.strictEqual(sharing.state(), 'allowed');
  found = 'Chrome';
  await wait(60);
  assert.deepStrictEqual([sharing.state(), sharing.share.by], ['allowed', 'Chrome']);
  found = null;
  await wait(60);
  assert.strictEqual(sharing.state(), null);
});

test('this computer answers', { skip: process.platform === 'darwin' && 'see capture.test.js' }, async t => {
  const start = Date.now();
  assert.strictEqual(await sharingApp(process.platform, execFile, {}), null);
  t.diagnostic(`${Date.now() - start} ms`);
});
