import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoLegacyConfig, readConfig } from './config.js';
import { readWorkingConfig } from './init/config.js';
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
  if (!pkg.devDependencies?.rulekite) return;
  // Until the project explicitly opts in, configuration errors should not
  // prevent installing the package needed to diagnose them.
  try {
    assertNoLegacyConfig(source, 'package.json');
    if (readConfig(readWorkingConfig(root)).hooks.autoInstall !== true) return;
  } catch (error) {
    console.warn('RuleKite: skipping automatic setup. ' + (error instanceof Error ? error.message : String(error)));
    return;
  }

  process.chdir(root);
  if (hasExternalManager()) throw new Error('Disable hooks.autoInstall in rulekite.jsonc for external managers.');
  installHook();
}

try {
  installForConsumer();
} catch (error) {
  console.error('RuleKite: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
}
