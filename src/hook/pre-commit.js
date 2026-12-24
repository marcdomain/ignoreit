// Runs from .git/ignoreit. No dependencies outside this folder.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { scanText, isSecretFile, encodedOnLines, plainConfig, isGuess } = require('./secrets');
const shared = require('./shared');

const git = args => execFileSync('git', args, { maxBuffer: 512 * 1024 * 1024 }).toString('utf8');

const readShared = () => {
  try {
    return fs.readFileSync(path.join(git(['rev-parse', '--show-toplevel']).trim(), shared.FILE), 'utf8');
  } catch (_) {
    return '';
  }
};

/** Added lines with their line numbers, so untouched code never blocks a commit. */
const addedLines = diff => {
  const result = [];
  let line = 0;
  let inHunk = false;
  diff.split('\n').forEach(text => {
    const hunk = /^@@ -\S+ \+(\d+)/.exec(text);
    if (hunk) {
      line = Number(hunk[1]);
      inHunk = true;
    } else if (inHunk && text.startsWith('+')) result.push([line++, text.slice(1)]);
  });
  return result;
};

const main = () => {
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
  } catch (_) { /* defaults */ }
  const allowed = (config.allow || []).reduce((list, source) => {
    try {
      return [...list, new RegExp(source)];
    } catch (_) {
      return list; // one invalid setting must not block every commit
    }
  }, []);
  // "Not a secret" choices shared with the team, committed as .ignoreit.json.
  const dismissed = [...(config.dismissed || []), ...shared.parse(readShared())];
  const problems = [];
  const notes = [];
  const files = git(['diff', '--cached', '--name-only', '--diff-filter=ACMRT', '-z']).split('\0').filter(Boolean);
  files.filter(file => !allowed.some(regex => regex.test(file))).forEach(file => {
    if (isSecretFile(file)) problems.push(`${file}: this looks like a secret file`);
    const diff = git(['--literal-pathspecs', 'diff', '--cached', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--', file]);
    const lines = addedLines(diff);
    const yaml = /\.ya?ml$/i.test(file) && lines.length > 0;
    const whole = yaml ? git(['show', `:${file}`]) : '';
    scanText(lines.map(([, text]) => text).join('\n'), dismissed, { file })
      .filter(f => !f.encoded && !(f.bare && yaml && !plainConfig(whole)))
      .forEach(f => (isGuess(f) ? notes : problems).push(`${file}:${lines[f.line][0]}: possible ${f.rule}`));
    if (yaml) {
      encodedOnLines(whole, new Set(lines.map(([n]) => n - 1)), dismissed)
        .forEach(f => problems.push(`${file}:${f.line + 1}: possible ${f.rule}, base64-encoded in a Kubernetes Secret`));
    }
  });
  if (notes.length) {
    console.error('\nignoreit: check these, they look like secrets (this does not block the commit):\n');
    notes.forEach(p => console.error(`  ${p}`));
    console.error('');
  }
  if (!problems.length) return 0;
  console.error('\nignoreit blocked this commit:\n');
  problems.forEach(p => console.error(`  ${p}`));
  console.error('\nFalse alarm? Add "ignoreit:allow" to the line, or run git commit --no-verify\n');
  return 1;
};

process.exitCode = main();
