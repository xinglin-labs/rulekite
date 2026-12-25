import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasExternalManager, read } from './init/managers.js';
import { installHook, skippedReason } from './init/setup.js';

function installForConsumer() {
  const root = process.env.INIT_CWD;
  if (skippedReason() || !root || !isAbsolute(root) || !existsSync(join(root, '.git'))) return;

  // A dlx invocation can inherit the caller's INIT_CWD. Only the copy linked
  // into that checkout as a direct development dependency owns its hooks.
  const linked = join(root, 'node_modules', 'rulekite');
  const self = fileURLToPath(new URL('../', import.meta.url));
  if (!existsSync(linked) || relative(realpathSync(linked), realpathSync(self))) return;
  const source = read(join(root, 'package.json'));
  if (source === undefined) return;
  const pkg = JSON.parse(source);
  if (!pkg.devDependencies?.rulekite || pkg.rulekite?.autoInstall !== true) return;

  process.chdir(root);
  if (hasExternalManager()) throw new Error('Disable rulekite.autoInstall for external managers.');
  installHook();
}

try {
  installForConsumer();
} catch (error) {
  console.error('RuleKite: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
}
