import { lstatSync, readFileSync } from 'node:fs';

export type Integration = 'native' | 'Husky' | 'Lefthook';

export function read(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile()) throw new Error('Expected a regular file at ' + path);
  return readFileSync(path, 'utf8');
}

export function configPath() {
  const names = ['lefthook', '.lefthook', '.config/lefthook'];
  const files = names.flatMap(name => ['yml', 'yaml', 'json', 'jsonc', 'toml']
    .map(ext => name + '.' + ext)).filter(path => lstatSync(path, { throwIfNoEntry: false }));
  if (files.length > 1 || (files[0] && !/\.ya?ml$/.test(files[0]))) {
    throw new Error('Expected a single YAML Lefthook config. Found: ' + files.join(', '));
  }
  if (files[0]?.startsWith('.config/') && lstatSync('.config').isSymbolicLink()) {
    throw new Error('Cannot edit a linked .config directory.');
  }
  return files[0] ?? 'lefthook.yml';
}

function detect(source: string): Integration {
  const pkg = JSON.parse(source);
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const scripts = [pkg.scripts?.prepare, pkg.scripts?.postinstall].join(' ');
  if (pkg.husky || pkg['simple-git-hooks'] || deps['simple-git-hooks'] || deps['@evilmartians/lefthook']) {
    throw new Error('Another hook manager is configured. Add "rulekite check --staged" manually.');
  }

  const dir = lstatSync('.husky', { throwIfNoEntry: false });
  if (dir && !dir.isDirectory()) throw new Error('Expected a regular .husky directory.');
  const husky = dir || deps.husky || /\bhusky\b/.test(scripts);
  const lefthook = deps.lefthook || /\blefthook\s+install\b/.test(scripts) ||
    lstatSync(configPath(), { throwIfNoEntry: false });
  if (husky && lefthook) {
    throw new Error('Both Husky and Lefthook detected. Choose one pre-commit manager before running init.');
  }
  if (husky && !deps.husky && !/\bhusky\b/.test(scripts) &&
      !lstatSync('.husky/pre-commit', { throwIfNoEntry: false }) &&
      !lstatSync('.husky/_', { throwIfNoEntry: false })) {
    throw new Error('Found .husky without a pre-commit manager. Initialize Husky or review the directory.');
  }
  return husky ? 'Husky' : lefthook ? 'Lefthook' : 'native';
}

export function integration(source: string, autoInstall?: boolean): Integration {
  const mode = detect(source);
  if (mode === 'native') return mode;
  const pkg = JSON.parse(source);
  const scripts = [pkg.scripts?.prepare, pkg.scripts?.postinstall].join(' ');
  if (autoInstall || /\brulekite\s+setup\b|rulekite\/setup/.test(scripts)) {
    throw new Error('Keep ' + mode + ' as the only installer. Remove RuleKite automatic setup first.');
  }
  return mode;
}

export function hasExternalManager(): boolean {
  return detect(read('package.json') ?? '{}') !== 'native';
}
