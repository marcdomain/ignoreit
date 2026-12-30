const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Capture } = require('./capture');
const { windowsShare, linuxShare } = require('./shareChecks');

/**
 * A screen recorder writes ~/.ignoreit/sharing.json while you share your screen
 * and deletes it when you stop: { "hide": true, "since": 1766073600, "by": "Recorder", "pid": 1234 }.
 * ignoreit only reads it. It can only add hiding, never show a value, so any app writing it is harmless.
 */
const DIR = path.join(os.homedir(), '.ignoreit');
const FILE = path.join(DIR, 'sharing.json');

/** Whether a process is running. EPERM means it runs as another user, which still counts. */
const running = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

/** The share described by the file's text, or null. A file left behind by an app that has quit counts as no share. */
const parse = (text, alive = running) => {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || data.hide !== true) return null;
  if (Number.isInteger(data.pid) && data.pid > 0 && !alive(data.pid)) return null;
  return { since: String(data.since == null ? '' : data.since), by: typeof data.by === 'string' ? data.by.slice(0, 40) : '' };
};

/**
 * Zoom on macOS. CptHost runs for the whole meeting, so it only says you're in one. While you share, Zoom
 * also shows its sharing border and toolbar: on-screen windows at layer 96 and 97. Only each window's
 * owner and layer are read, never titles or contents.
 */
const ZOOM_SHARING_WINDOWS = `ObjC.import('CoreGraphics');
const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0));
let n = 0;
for (let i = 0; i < list.count; i++) {
  const w = list.objectAtIndex(i);
  const layer = ObjC.unwrap(w.objectForKey('kCGWindowLayer'));
  if (ObjC.unwrap(w.objectForKey('kCGWindowOwnerName')) === 'zoom.us' && (layer === 96 || layer === 97)) n++;
}
String(n);`;

const run = (exec, cmd, args) => new Promise(resolve => {
  exec(cmd, args, { windowsHide: true, timeout: 3000 }, (error, out) => resolve(error ? null : String(out || '')));
});

/**
 * The app sharing your screen right now, true when the system doesn't say which, or null.
 * On macOS this is Zoom only, `seen.meeting` says whether you're in a meeting, and capture.js notices the other apps.
 */
const sharingApp = async (platform = process.platform, exec = execFile, seen = {}) => {
  if (platform === 'win32') return windowsShare(exec, seen);
  if (platform === 'linux') return linuxShare(exec, seen);
  if (platform !== 'darwin') return null;
  const meeting = await run(exec, 'pgrep', ['-x', 'CptHost']);
  seen.meeting = Boolean(meeting && meeting.trim());
  if (!seen.meeting) return null;
  const windows = await run(exec, 'osascript', ['-l', 'JavaScript', '-e', ZOOM_SHARING_WINDOWS]);
  return Number(windows) > 0 ? 'Zoom' : null;
};

class Sharing {
  constructor({ dir = DIR, onChange = () => {}, alive = running } = {}) {
    this.dir = dir;
    this.file = path.join(dir, 'sharing.json');
    this.onChange = onChange;
    this.alive = alive;
    this.fileShare = null;
    this.linkShare = null;
    this.appShare = null;
    this.app = null;
    this.captured = false;
    this.share = null;
    this.allowedSince = null;
  }

  /** The vscode:// link: hide=true starts a share and hide=false ends it, like the file, without changing settings. */
  setLink(on) {
    this.linkShare = on ? this.linkShare || { since: `link-${Date.now()}`, by: 'a link' } : null;
    this.update();
  }

  /**
   * `captured`: something captures the screen. `app`: which app, when known. On macOS they come from two checks.
   * They notice the same share a moment apart, so together they are one share.
   */
  setApp({ app = this.app, captured = this.captured }) {
    if (this.disposed) return;
    this.app = app;
    this.captured = captured;
    if (!app && !captured) this.appShare = null;
    else if (!this.appShare) this.appShare = { since: `app-${Date.now()}`, by: app || '' };
    else if (app) this.appShare.by = app;
    this.update();
  }

  /**
   * Checks every `every` ms during a meeting whether a meeting app is sharing your screen, and every `idle` ms
   * for a meeting starting, so it costs little the rest of the day. `capture` notices the other apps. `enabled` is read before each check.
   */
  watchApps({ detect = sharingApp, every = 2000, idle = 5000, enabled = () => true, platform = process.platform, capture = detect === sharingApp && platform === 'darwin' ? options => new Capture(options) : null } = {}) {
    clearTimeout(this.appTimer);
    if (this.capture) this.capture.stop();
    this.capture = null;
    if (detect === sharingApp && !['darwin', 'win32', 'linux'].includes(platform)) return Promise.resolve();
    if (capture) this.capture = capture({ onChange: captured => this.setApp({ captured }) });
    const seen = {};
    const tick = async () => {
      if (this.busy) return;
      this.busy = true;
      try {
        const on = enabled();
        if (this.capture) this.capture[on ? 'start' : 'stop']();
        const found = on ? await detect(platform, execFile, seen) : null;
        const app = found === true ? null : found;
        this.setApp(this.capture ? { app } : { app, captured: found === true });
      } catch {
        // a failed check changes nothing
      } finally {
        this.busy = false;
        if (!this.disposed) this.appTimer = setTimeout(tick, seen.wait || (seen.meeting === false ? idle : every));
      }
    };
    return tick();
  }

  start() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch {
      return;
    }
    this.check();
    // The file is created and deleted, so watch the folder. The timer also notices an app that quit without deleting it.
    try {
      this.watcher = fs.watch(this.dir, () => {
        clearTimeout(this.soon);
        this.soon = setTimeout(() => this.check(), 100);
      });
      this.watcher.on('error', () => {});
    } catch {
      this.watcher = null;
    }
    this.timer = setInterval(() => this.check(), 30000);
  }

  check() {
    let text;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch {
      text = null;
    }
    this.fileShare = text === null ? null : parse(text, this.alive);
    this.update();
  }

  update() {
    const share = this.fileShare || this.appShare || this.linkShare;
    const before = this.share;
    this.share = share;
    const changed = Boolean(before) !== Boolean(share) || (before && share && before.since !== share.since);
    if (changed) {
      // A new share hides values again, even if you showed them during the last one.
      if (!share || !before || before.since !== share.since) this.allowedSince = null;
      this.onChange(share, before);
    }
  }

  /** True while a share is on and you haven't chosen to show values during it. */
  hides() {
    return Boolean(this.share) && this.allowedSince !== this.share.since;
  }

  /** During a share, the share decides, not your setting: 'hide', 'allowed', or null when there is no share. */
  state() {
    return !this.share ? null : this.hides() ? 'hide' : 'allowed';
  }

  /** You chose to show values during this share. They stay shown until a new share starts. */
  allow() {
    if (this.share) this.allowedSince = this.share.since;
  }

  /** You chose to hide them again during this share. */
  hideAgain() {
    this.allowedSince = null;
  }

  dispose() {
    clearTimeout(this.soon);
    clearInterval(this.timer);
    this.disposed = true;
    clearTimeout(this.appTimer);
    if (this.capture) this.capture.stop();
    if (this.watcher) this.watcher.close();
  }
}

module.exports = { Sharing, parse, running, sharingApp, DIR, FILE };
