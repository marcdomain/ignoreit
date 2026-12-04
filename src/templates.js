const TEMPLATES = [
  { name: 'Node.js', markers: ['package.json'], rules: ['node_modules/', 'coverage/', 'npm-debug.log*', '*.tsbuildinfo'] },
  { name: 'Next.js', markers: ['next.config.js', 'next.config.mjs', 'next.config.ts'], rules: ['.next/', 'out/'] },
  { name: 'Python', markers: ['requirements.txt', 'pyproject.toml', 'setup.py', 'Pipfile'], rules: ['__pycache__/', '*.py[cod]', '.venv/', 'venv/', '.pytest_cache/'] },
  { name: 'Rust', markers: ['Cargo.toml'], rules: ['/target/'] },
  { name: 'Go', markers: ['go.mod'], rules: ['*.test', '*.out'] },
  { name: 'Java (Maven)', markers: ['pom.xml'], rules: ['target/', '*.class'] },
  { name: 'Java/Kotlin (Gradle)', markers: ['build.gradle', 'build.gradle.kts'], rules: ['.gradle/', 'build/', '*.class'] },
  { name: 'PHP', markers: ['composer.json'], rules: ['/vendor/'] },
  { name: 'Ruby', markers: ['Gemfile'], rules: ['/.bundle/', '/log/', '/tmp/'] },
  { name: 'Flutter', markers: ['pubspec.yaml'], rules: ['.dart_tool/', 'build/'] },
  { name: 'Terraform', markers: ['main.tf'], rules: ['.terraform/', '*.tfstate', '*.tfstate.*'] }
];

const bare = rule => rule.replace(/^\//, '').replace(/\/$/, '');

/** Rules worth suggesting for the files at the project root, minus those already present. */
const suggest = (names, existing) => {
  const have = new Set(existing.map(bare));
  const result = new Map();
  TEMPLATES.filter(t => t.markers.some(m => names.includes(m)))
    .forEach(t => t.rules.filter(r => !have.has(bare(r)) && !result.has(r)).forEach(r => result.set(r, t.name)));
  return [...result].map(([rule, source]) => ({ rule, source }));
};

module.exports = { suggest };
