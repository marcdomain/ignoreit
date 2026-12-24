const { test } = require('node:test');
const assert = require('node:assert');
const { collect } = require('./vscode/log');

test('only test results are shown from VS Code\'s output, and all of it is kept', () => {
  const shown = [];
  const log = collect({ print: line => shown.push(line), all: false });
  log.stderr.write('[AgentHost] Request 8 failed: {\n');
  log.stdout.write('ok - fir');
  log.stderr.write('Error: Unexpected SIGPIPE\n');
  log.stdout.write('st\r\nnot ok - second\nError: why\n');
  assert.deepStrictEqual(shown, ['ok - first', 'not ok - second']);
  assert.ok(log.everything().includes('Unexpected SIGPIPE') && log.everything().includes('Error: why'));
  assert.strictEqual(log.finished(), false);
  log.stdout.write('all 2 tests passed inside VS Code\n');
  assert.strictEqual(log.finished(), true);
});
