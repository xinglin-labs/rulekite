import { lstatSync, readFileSync } from 'node:fs';

export type Integration = 'native' | 'Husky';

export function read(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile()) throw new Error('Expected a regular file at ' + path);
  return readFileSync(path, 'utf8');
}

function hasLefthookConfig(): boolean {
  const names = ['lefthook', '.lefthook', '.config/lefthook'];
  const extensions = ['yml', 'yaml', 'json', 'jsonc', 'toml'];
  return names.some(name => extensions.some(ext => lstatSync(name + '.' + ext, { throwIfNoEntry: false })));
}

function detect(source: string): Integration | 'manual' {
  const pkg = JSON.parse(source);
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const scripts = [pkg.scripts?.prepare, pkg.scripts?.postinstall].join(' ');
  if (pkg.husky || pkg['simple-git-hooks'] || deps['simple-git-hooks']) {
    throw new Error('Another hook manager is configured. Add "rulekite check --staged" manually.');
  }

  if (deps.lefthook || deps['@evilmartians/lefthook'] || /\blefthook\s+install\b/.test(scripts) || hasLefthookConfig()) {
    return 'manual';
  }
  const dir = lstatSync('.husky', { throwIfNoEntry: false });
  if (dir && !dir.isDirectory()) throw new Error('Expected a regular .husky directory.');
  const husky = dir || deps.husky || /\bhusky\b/.test(scripts);
  if (husky && !deps.husky && !/\bhusky\b/.test(scripts) &&
      !lstatSync('.husky/pre-commit', { throwIfNoEntry: false }) &&
      !lstatSync('.husky/_', { throwIfNoEntry: false })) {
    throw new Error('Found .husky without a pre-commit manager. Initialize Husky or review the directory.');
  }
  return husky ? 'Husky' : 'native';
}

export function integration(source: string, autoInstall?: boolean): Integration {
  const mode = detect(source);
  if (mode === 'native') return mode;
  if (mode === 'manual') {
    throw new Error('Lefthook detected. Keep your existing hooks and add "rulekite check --staged" manually.');
  }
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
