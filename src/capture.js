const { spawn } = require('child_process');

/**
 * Whether anything is capturing the screen on macOS: a share in WhatsApp, Teams, Meet, Slack or Zoom, or a
 * recording. macOS answers yes or no. It doesn't say which app, and nothing on the screen is read.
 *
 * CGSIsScreenWatcherPresent isn't documented by Apple. If a macOS version drops it, the script fails and
 * only the Zoom check in sharing.js is left.
 *
 * One small process answers once a second, which is lighter than starting one for each check. It ends by itself
 * when VS Code does: its parent changes.
 */
const SCRIPT = `ObjC.import('CoreGraphics');
ObjC.bindFunction('CGSIsScreenWatcherPresent', ['bool', []]);
ObjC.bindFunction('getppid', ['int', []]);
const parent = $.getppid();
while ($.getppid() === parent) {
  console.log('capture ' + ($.CGSIsScreenWatcherPresent() ? 1 : 0));
  delay(1);
}`;

const osascript = () => spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT], { stdio: ['ignore', 'ignore', 'pipe'] });

class Capture {
  /** `onChange` gets true when a capture starts and false when it ends. */
  constructor({ onChange, start = osascript, retry = 5000, silence = 15000 }) {
    this.onChange = onChange;
    this.spawn = start;
    this.retry = retry;
    this.silence = silence;
    this.on = false;
    this.quiet = 0;
    this.failures = 0;
  }

  /** Does nothing when it's already running, or when this Mac can't answer. */
  start() {
    if (this.child || this.timer || this.failures >= 3) return;
    let child;
    try {
      child = this.spawn();
    } catch {
      this.failures = 3;
      return;
    }
    this.child = child;
    let rest = '';
    const ended = () => {
      if (this.child !== child) return;
      this.child = null;
      clearTimeout(this.watchdog);
      this.failures++;
      // While it restarts the last answer stands: showing values in the middle of a share is the worse mistake.
      if (this.failures >= 3) return this.set(false);
      this.timer = setTimeout(() => {
        this.timer = null;
        this.start();
      }, this.retry);
    };
    child.on('error', ended);
    child.on('exit', ended);
    child.stderr.on('data', data => {
      if (this.child !== child) return;
      const lines = (rest + data).split('\n');
      rest = lines.pop().slice(-200);
      lines.forEach(line => {
        const answer = /^capture ([01])\s*$/.exec(line);
        if (answer) this.read(answer[1] === '1', child);
      });
    });
    this.watch(child);
  }

  /** Restarts a process that stopped answering. */
  watch(child) {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => child.kill(), this.silence);
  }

  read(on, child) {
    this.watch(child);
    this.failures = 0;
    this.quiet = on ? 0 : this.quiet + 1;
    // Hides at once, and shows again only after two answers in a row, in case a share pauses for a moment.
    if (on) this.set(true);
    else if (this.quiet >= 2) this.set(false);
  }

  set(on) {
    if (this.on === on) return;
    this.on = on;
    this.onChange(on);
  }

  stop() {
    clearTimeout(this.timer);
    clearTimeout(this.watchdog);
    this.timer = null;
    const child = this.child;
    this.child = null;
    if (child) child.kill();
    this.quiet = 0;
    this.failures = 0;
    this.set(false);
  }
}

module.exports = { Capture, SCRIPT };
