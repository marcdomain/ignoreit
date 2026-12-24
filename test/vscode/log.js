const { Writable } = require('stream');

/**
 * VS Code prints a lot of its own messages, some of them errors that have nothing to do with ignoreit. This shows
 * only the test results as they come, and keeps the rest for when something fails. VSCODE_LOG=1 shows everything.
 */
const collect = ({ print = line => console.log(line), all = Boolean(process.env.VSCODE_LOG) } = {}) => {
  const lines = [];
  let finished = false;
  const take = line => {
    lines.push(line);
    if (/^all \d+ tests passed inside VS Code$/.test(line)) finished = true;
    if (all || /^(?:not ok|ok) - |^all \d+ tests passed/.test(line)) print(line);
  };
  /** One for each of stdout and stderr, since a line can arrive in pieces. */
  const stream = () => {
    let rest = '';
    return new Writable({
      write(chunk, _, done) {
        const parts = (rest + chunk).split(/\r?\n/);
        rest = parts.pop();
        parts.forEach(take);
        done();
      },
      final(done) {
        if (rest) take(rest);
        done();
      }
    });
  };
  return { stdout: stream(), stderr: stream(), finished: () => finished, everything: () => lines.join('\n') };
};

module.exports = { collect };
