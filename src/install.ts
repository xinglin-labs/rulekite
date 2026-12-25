import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configPath, mergeLefthook } from './init/lefthook.js';
import { managers } from './init/manifest.js';
import { installHook, repoRoot, skippedReason } from './init/setup.js';

function readFile(path: string): string {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Expected a regular file at ' + path + '.');
  }
  return readFileSync(path, 'utf8');
}

function installForConsumer() {
  const root = process.env.INIT_CWD;
  if (skippedReason() || !root || !isAbsolute(root) || !existsSync(join(root, '.git'))) return;

  // A dlx invocation can inherit the caller's INIT_CWD. Only the copy linked
  // into that checkout as a direct development dependency owns its hooks.
  const linked = join(root, 'node_modules', 'rulekite');
  const self = fileURLToPath(new URL('../', import.meta.url));
  if (!existsSync(linked) || relative(realpathSync(linked), realpathSync(self))) return;
  const manifest = join(root, 'package.json');
  if (!existsSync(manifest)) return;
  const pkg = JSON.parse(readFile(manifest));
  if (!pkg.devDependencies?.rulekite || pkg.rulekite?.autoInstall !== true) return;
  if (!pkg.devDependencies.lefthook) throw new Error('Add Lefthook as a development dependency.');

  process.chdir(root);
  if (lstatSync('.git').isSymbolicLink()) throw new Error('Cannot install hooks through a linked .git path.');
  repoRoot();
  const yaml = configPath();
  const source = readFile(yaml);
  if (mergeLefthook(source, managers.pnpm.check) !== source) {
    throw new Error('Missing RuleKite pre-commit check in ' + yaml + '. Run rulekite init.');
  }
  installHook();
}

try {
  installForConsumer();
} catch (error) {
  console.error('RuleKite: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
}
