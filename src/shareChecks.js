const os = require('os');
const path = require('path');

/**
 * Whether an app is capturing the screen on Windows and on Linux. macOS is in capture.js.
 * Each check returns the app's name, true when the system doesn't say which app, or null.
 * A check that fails throws, so the last answer stands.
 */
const run = (exec, cmd, args) => new Promise((resolve, reject) => {
  exec(cmd, args, { windowsHide: true, timeout: 5000, maxBuffer: 32 * 1024 * 1024 }, (error, out) => {
    if (error) reject(error);
    else resolve(String(out || ''));
  });
});

const NAMES = [[/^chrome$/i, 'Chrome'], [/^msedge$/i, 'Edge'], [/^firefox$/i, 'Firefox'], [/whatsapp/i, 'WhatsApp'], [/teams/i, 'Teams'], [/^zoom/i, 'Zoom'], [/^slack$/i, 'Slack'], [/^discord$/i, 'Discord'], [/^obs\d*$/i, 'OBS']];

/** 'NonPackaged\\C:#Program Files#Zoom#bin#Zoom.exe' or a Store app such as 'MSTeams_8wekyb3d8bbwe', as a name to show. */
const appName = key => {
  const last = key.split('\\').pop();
  const name = last.includes('#') ? last.split('#').pop().replace(/\.exe$/i, '') : last.split('_')[0].split('.').pop();
  const known = NAMES.find(([pattern]) => pattern.test(name));
  return (known ? known[1] : name).slice(0, 40);
};

/**
 * Windows keeps, for each app, when it last started and stopped capturing the screen, for Settings › Privacy.
 * The stop time is 0 while it captures. A start from before the computer did is left over from a crash.
 */
const CONSENT = 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\';
const KINDS = ['graphicsCaptureWithoutBorder', 'graphicsCaptureProgrammatic'];
const SYSTEM = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const REG = path.win32.join(SYSTEM, 'reg.exe');
const POWERSHELL = path.win32.join(SYSTEM, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
/** A Windows time, in 100 ns since 1601, as milliseconds since 1970. */
const filetime = value => Number(BigInt(value) / 10000n) - 11644473600000;

/** The apps capturing the screen in reg.exe's output: [{ key, start }]. */
const capturing = (text, booted = 0) => {
  const apps = [];
  text.split(/\r?\n/).forEach(line => {
    if (/^HKEY_/.test(line)) {
      apps.push({ key: line.trim() });
      return;
    }
    const value = /^\s+LastUsedTime(Start|Stop)\s+REG_QWORD\s+(0x[0-9a-f]+)/i.exec(line);
    if (value && apps.length) apps[apps.length - 1][value[1].toLowerCase()] = value[2];
  });
  return apps.filter(a => a.start && a.stop && BigInt(a.stop) === 0n)
    .map(a => ({ key: a.key, start: filetime(a.start) }))
    .filter(a => a.start >= booted);
};

/**
 * Whether the app that started a capture has quit. Windows never writes the stop time of an app that crashed, so
 * without this, values would stay hidden until a restart. The app counts as running if any process with its name
 * started before the capture did. If that can't be told, as for Store apps, it counts as running too.
 */
const quit = async (exec, { key, start }) => {
  const exe = key.split('\\').pop();
  const name = exe.split('#').pop().replace(/\.exe$/i, '');
  // The name goes into a script, so only plain characters are let through: no quotes, $ or ;.
  if (!exe.includes('#') || !/^[\w .+()-]+$/.test(name)) return false;
  const script = `Get-Process | Where-Object { $_.ProcessName -eq '${name}' } | ForEach-Object { try { $_.StartTime.ToFileTimeUtc() } catch { '?' } }; 'done'`;
  let out;
  try {
    out = (await run(exec, POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script])).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  } catch {
    return false;
  }
  if (out.pop() !== 'done') return false;
  return out.every(time => /^\d+$/.test(time) && filetime(time) > start + 2000);
};

const RECHECK = 15000;

const windowsShare = async (exec, seen = {}) => {
  const texts = await Promise.all(KINDS.map(kind => run(exec, REG, ['query', CONSENT + kind, '/s']).catch(error => {
    // 1 means there is no such entry: no app has captured the screen yet.
    if (error.code === 1) return '';
    throw error;
  })));
  const booted = Date.now() - os.uptime() * 1000 - 60000;
  seen.checked = seen.checked || new Map();
  for (const app of texts.flatMap(text => capturing(text, booted))) {
    const id = `${app.key} ${app.start}`;
    const last = seen.checked.get(id);
    // A capture that has just started hides values at once. An older one is checked first, then now and then.
    if (!last && Date.now() - app.start < 10000) seen.checked.set(id, { at: Date.now(), quit: false });
    else if (!last || (!last.quit && Date.now() - last.at > RECHECK)) seen.checked.set(id, { quit: await quit(exec, app), at: Date.now() });
    if (!seen.checked.get(id).quit) return appName(app.key);
  }
  return null;
};

/**
 * On Linux desktops that use Wayland, the desktop hands the screen to other apps as a PipeWire video stream, which
 * is there only during the share. Cameras are PipeWire video too, so they are left out. On X11 nothing shows it.
 */
const casting = nodes => nodes.some(node => {
  if (!node || !/:Node$/.test(node.type || '')) return false;
  const info = node.info || {};
  const props = info.props || {};
  if (props['media.role'] === 'Camera' || props['device.api'] || /^(v4l2|libcamera)/.test(props['node.name'] || '')) return false;
  if (props['media.class'] === 'Stream/Output/Video') return true;
  return props['media.class'] === 'Video/Source' && info.state === 'running';
});

const linuxShare = async (exec, seen) => {
  try {
    const nodes = JSON.parse(await run(exec, 'pw-dump', []));
    seen.failed = 0;
    seen.wait = undefined;
    return casting(nodes) || null;
  } catch (error) {
    seen.failed = (seen.failed || 0) + 1;
    if (error.code !== 'ENOENT' && seen.failed < 3) throw error;
    // No PipeWire here, so look again only now and then.
    seen.wait = 60000;
    return null;
  }
};

module.exports = { windowsShare, linuxShare, capturing, casting, appName };
