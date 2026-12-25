import { existsSync } from 'node:fs';
import { applyEdits, modify } from 'jsonc-parser';
import type { Integration } from './managers.js';
import { pnpmVersion } from './pnpm.js';
import { assertNoLegacyConfig } from '../config.js';

export const managers = {
  pnpm: { lock: 'pnpm-lock.yaml', check: 'pnpm exec rulekite check --staged' },
  npm: { lock: 'package-lock.json', check: 'npm exec --offline -- rulekite check --staged' },
  yarn: { lock: 'yarn.lock', check: 'yarn rulekite check --staged' },
};

export type Manager = keyof typeof managers;

function detectManager(declared: unknown): Manager {
  const locks = (Object.keys(managers) as Manager[]).filter(name => existsSync(managers[name].lock));
  const name = typeof declared === 'string' ? declared.split('@')[0] : undefined;
  if (existsSync('bun.lock') || existsSync('bun.lockb') || existsSync('npm-shrinkwrap.json') ||
      (declared !== undefined && (!name || !Object.hasOwn(managers, name)))) {
    throw new Error('Unsupported package manager or lockfile. Use pnpm, npm or Yarn Classic.');
  }
  if (locks.length > 1 || (name && locks.length && name !== locks[0])) {
    throw new Error('Conflicting package managers. Resolve the lockfiles and packageManager first.');
  }
  const manager = (name as Manager) || locks[0] ||
    (process.env.npm_config_user_agent?.startsWith('npm/') ? 'npm' : 'pnpm');
  if (manager === 'yarn' && (existsSync('.yarnrc.yml') || (name && !String(declared).startsWith('yarn@1.')))) {
    throw new Error('Automatic setup supports Yarn Classic with node_modules only.');
  }
  return manager;
}

// A production-only install may omit the development dependency before prepare even starts.
const prepare = 'node -e "if (require(\'fs\').existsSync(\'node_modules/rulekite\')) import(\'rulekite/setup\')"';

function setField(text: string, path: string[], value: string | boolean | undefined) {
  const indent = text.match(/\n([ \t]+)"/)?.[1] ?? '  ';
  const formattingOptions = {
    insertSpaces: !indent.includes('\t'),
    tabSize: indent.length,
    eol: text.includes('\r\n') ? '\r\n' : '\n',
  };
  return applyEdits(text, modify(text, path, value, { formattingOptions }));
}

export function updateConfig(source: string | undefined, automatic: boolean): string {
  if (source === undefined) {
    return JSON.stringify({
      $schema: './node_modules/rulekite/schema.json',
      hooks: automatic ? { autoInstall: true } : undefined,
    }, null, 2) + '\n';
  }
  return automatic ? setField(source, ['hooks', 'autoInstall'], true) : source;
}

export function updateManifest(
  source: string, version: string, migrate = false, mode: Integration = 'native', autoInstall?: boolean,
) {
  assertNoLegacyConfig(source, 'package.json');
  const pkg = JSON.parse(source);
  const manager = detectManager(pkg.packageManager);
  if (pkg.name === 'rulekite') throw new Error('Cannot add RuleKite as a dependency of itself.');
  for (const field of ['devDependencies', 'dependencies', 'scripts']) {
    const value = pkg[field];
    if (value !== undefined && (typeof value !== 'object' || !value || Array.isArray(value))) {
      throw new Error('Invalid ' + field + ' in package.json.');
    }
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const old = pkg.scripts?.prepare ?? '';
  if (typeof old !== 'string') throw new Error('Expected scripts.prepare to be a string.');
  const current = old.trim();
  const suffix = [prepare, 'rulekite setup'].find(script =>
    current === script || current.endsWith(' && ' + script));
  const prefix = suffix ? current.slice(0, -suffix.length).replace(/\s*&&\s*$/, '') : current;
  const packageManager: string | undefined = pkg.packageManager;
  let text = source;
  if (!deps.rulekite || /^[~^]?0\.(?:[123]\.\d+|4\.0)$/.test(deps.rulekite)) {
    const section = pkg.dependencies?.rulekite ? 'dependencies' : 'devDependencies';
    text = setField(text, [section, 'rulekite'], version);
  }
  const dependenciesChanged = text !== source;
  if (mode !== 'native') {
    if (migrate) throw new Error('Use --auto-install only with native hooks. Keep the ' + mode + ' installer.');
    return { text, manager, dependenciesChanged, packageManager, automatic: false };
  }
  const pnpm = pnpmVersion(packageManager);
  const automatic = migrate || autoInstall === true ||
    (manager === 'pnpm' && !suffix && autoInstall !== false && pnpm.selectiveCache);
  if (automatic && (manager !== 'pnpm' || pnpm.major < 10)) {
    throw new Error('Automatic installation requires pnpm 10 or newer. Check packageManager or run via pnpm dlx.');
  }
  if (automatic && suffix && !migrate) {
    throw new Error('Both hook installers are configured. Run init --auto-install to migrate scripts.prepare.');
  }
  if (automatic && pkg.dependencies?.rulekite) {
    throw new Error('Automatic installation requires rulekite in devDependencies only.');
  }
  if (/\brulekite\b|\blefthook\s+install\b/.test(prefix) ||
      ((!automatic || suffix) && /[\r\n#]|[;&|\\]$/.test(prefix))) {
    throw new Error('Cannot safely merge scripts.prepare. Review the existing hook setup.');
  }
  if (automatic && /\brulekite\s+setup\b|rulekite\/setup|\blefthook\s+install\b/.test(pkg.scripts?.postinstall ?? '')) {
    throw new Error('Review the hook installer in scripts.postinstall before enabling automatic setup.');
  }

  if (automatic) {
    if (suffix) text = setField(text, ['scripts', 'prepare'], prefix || undefined);
  } else if (!suffix) {
    text = setField(text, ['scripts', 'prepare'], current ? old + ' && ' + prepare : prepare);
  }
  return { text, manager, dependenciesChanged, packageManager, automatic };
}
