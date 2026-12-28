import { existsSync } from 'node:fs';
import { assertNoLegacyConfig, readConfig } from '../config.js';
import { readWorkingConfig } from './config.js';
import { externalPlan, localCommandReady } from './external.js';
import { integration, read } from './managers.js';
import { inspectNativeHook, installHook, installedCli, repoRoot, skippedReason } from './setup.js';

function diagnose(fix: boolean) {
  repoRoot();
  const source = read('package.json');
  if (!source) throw new Error('Expected package.json at the Git root.');
  assertNoLegacyConfig(source, 'package.json');
  const pkg = JSON.parse(source);
  const { autoInstall } = readConfig(readWorkingConfig()).hooks;
  const mode = integration(source, autoInstall);
  console.log('Pre-commit manager: ' + mode);
  if (!pkg.devDependencies?.rulekite && !pkg.dependencies?.rulekite) {
    throw new Error('RuleKite is not declared in this project. Run rulekite init.');
  }
  const version = installedCli();
  if (!version) throw new Error('Install the project development dependencies and a local RuleKite release with rulekite.jsonc support.');
  console.log('Local RuleKite: ' + version);

  if (mode !== 'native') {
    const { edit, issue } = externalPlan(mode);
    if (edit.before !== edit.after) throw new Error('Missing staged check in ' + edit.path + '. Run rulekite init.');
    if (issue) throw new Error(issue);
    const name = mode.toLowerCase();
    if ((pkg.devDependencies?.[name] || pkg.dependencies?.[name]) && !existsSync('node_modules/' + name + '/package.json')) {
      throw new Error('Missing local ' + mode + ' dependency. Reinstall the project dependencies.');
    }
    if (!localCommandReady()) {
      throw new Error('Missing local RuleKite command. Reinstall the development dependencies.');
    }
    if (mode === 'Husky' && process.env.HUSKY === '0') throw new Error('Husky is disabled by HUSKY=0.');
    if (mode === 'Lefthook' && /^(0|false)$/.test(process.env.LEFTHOOK ?? '')) {
      throw new Error('Lefthook is disabled by LEFTHOOK.');
    }
    console.log(mode + ' pre-commit dispatcher and staged check are configured.');
    return;
  }

  let status = inspectNativeHook();
  if (status.state === 'missing' && fix) {
    const reason = skippedReason();
    if (reason) throw new Error('Cannot install a hook in this environment: ' + reason);
    installHook();
    status = inspectNativeHook();
    if (status.state === 'ready') console.log('Restored the missing RuleKite pre-commit hook.');
  }
  if (status.state === 'missing') throw new Error(status.message + '. Run rulekite doctor --fix.');
  if (status.state === 'conflict') throw new Error(status.message + '. Review the hook manually.');
  console.log(status.message + '.');
}

export function doctor(fix: boolean): number {
  try {
    diagnose(fix);
    return 0;
  } catch (error) {
    console.error('RuleKite: ' + (error instanceof Error ? error.message : String(error)));
    return 1;
  }
}
