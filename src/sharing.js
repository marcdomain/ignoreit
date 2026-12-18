const fs = require('fs');
const os = require('os');
const path = require('path');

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

class Sharing {
  constructor({ dir = DIR, onChange = () => {}, alive = running } = {}) {
    this.dir = dir;
    this.file = path.join(dir, 'sharing.json');
    this.onChange = onChange;
    this.alive = alive;
    this.fileShare = null;
    this.linkShare = null;
    this.share = null;
    this.allowedSince = null;
  }

  /** The vscode:// link: hide=true starts a share and hide=false ends it, like the file, without changing settings. */
  setLink(on) {
    this.linkShare = on ? this.linkShare || { since: `link-${Date.now()}`, by: 'a link' } : null;
    this.update();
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
    const share = this.fileShare || this.linkShare;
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
    if (this.watcher) this.watcher.close();
  }
}

module.exports = { Sharing, parse, running, DIR, FILE };
