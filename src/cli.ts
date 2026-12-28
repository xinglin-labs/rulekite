#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { init } from './init/index.js';
import { setup } from './init/setup.js';
import { doctor } from './init/doctor.js';
import { checkStaged } from './rules/engine.js';

const usage = [
  'Usage: rulekite check --staged',
  '       rulekite init [--dry-run] [--auto-install]',
  '       rulekite setup',
  '       rulekite doctor [--fix]',
].join('\n');
const version: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'auto-install': { type: 'boolean' },
      fix: { type: 'boolean' },
      staged: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      version: { type: 'boolean', short: 'v' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.version) {
    console.log(version);
    return 0;
  }
  if (values.help) {
    console.log(usage);
    console.log('max-file-lines checks staged source files against a 500-line default limit.');
    console.log('asset-path-case compares local asset references with paths in the Git index.');
    console.log('import-path-case compares local module imports with paths in the Git index.');
    console.log('invalid-html-nesting checks React web markup and new nesting violations in unchanged callers.');
    console.log('lowercase-directories checks new and renamed directories for spaces and uppercase letters, with Next.js route exceptions.');
    console.log('Configure rules and exclusions in rulekite.jsonc at the Git root. Use the exact lowercase filename.');
    console.log('Use init --auto-install to migrate a previous setup or opt into automatic installation on older pnpm.');
    console.log('Preview and confirm project changes with init. Use doctor --fix to restore a missing native hook.');
    return 0;
  }
  if (positionals.length !== 1) throw new Error(usage);
  if (positionals[0] === 'doctor' && !values.staged && !values['dry-run'] && !values['auto-install']) {
    return doctor(!!values.fix);
  }
  if (values.fix) throw new Error(usage);
  if (positionals[0] === 'init' && !values.staged) {
    await init(version, !!values['dry-run'], !!values['auto-install']);
    return 0;
  }
  if (values['auto-install']) throw new Error(usage);
  if (positionals[0] === 'setup' && !values.staged && !values['dry-run']) {
    setup();
    return 0;
  }
  if (positionals[0] !== 'check' || !values.staged || values['dry-run']) {
    throw new Error(usage);
  }

  return checkStaged();
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error('RuleKite: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
}
