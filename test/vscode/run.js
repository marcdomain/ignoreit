// Runs suite.js inside a real VS Code, with a small Git project open.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runTests } = require('@vscode/test-electron');
const { fakeKey } = require('./fixture');

const main = async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ignoreit-vscode-')));
  const project = path.join(base, 'project');
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
    fs.writeFileSync(path.join(project, name), text);
  };
  write('.env', 'API_KEY=fake\n');
  write('src/mail.js', `const mail = connect('${fakeKey}');\n`);
  write('.vscode/settings.json', JSON.stringify({ 'ignoreit.clearClipboardAfter': 1 }));
  execFileSync('git', ['init', '-q'], { cwd: project });
  // A commit guard turned on by an older version.
  await require('../../src/guard').install(project);
  fs.writeFileSync(path.join(project, '.git', 'ignoreit', 'secrets.js'), '// an older version\n');
  try {
    await runTests({
      version: process.env.VSCODE_VERSION || 'stable',
      extensionDevelopmentPath: path.resolve(__dirname, '..', '..'),
      extensionTestsPath: path.join(__dirname, 'suite.js'),
      // A short folder: macOS limits the length of the socket path VS Code makes in it.
      launchArgs: [project, '--disable-extensions', '--disable-workspace-trust', '--user-data-dir', path.join(base, 'user')]
    });
  } finally {
    try {
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
    } catch (_) { /* Windows may still hold a file */ }
  }
};

main().catch(error => {
  console.error(error);
  process.exit(1);
});
