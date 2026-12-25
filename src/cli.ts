#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { init } from './init/index.js';
import { setup } from './init/setup.js';
import { createFilter, isGenerated, readExcludes } from './config.js';
import { readBlobs, stagedFiles, stagedManifest } from './git.js';
import { report } from './reporter.js';
import { checkFile, type Violation } from './rules/max-file-lines.js';

const usage = [
  'Usage: rulekite check --staged',
  '       rulekite init [--dry-run] [--auto-install]',
  '       rulekite setup',
].join('\n');
const version: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'auto-install': { type: 'boolean' },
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
    console.log('Check staged source files against the 500-line limit (RK001).');
    console.log('Use init --auto-install to migrate a previous setup or opt into automatic installation on older pnpm.');
    console.log('Preview and confirm project changes with init. Use setup to reinstall the hook.');
    return 0;
  }
  if (positionals.length !== 1) throw new Error(usage);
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

  const include = createFilter(readExcludes(stagedManifest()));
  const entries = stagedFiles().filter(entry => include(entry.path));
  const violations: Violation[] = [];
  let checked = 0;
  for (const { path, source } of readBlobs(entries)) {
    if (isGenerated(source)) continue;
    checked++;
    const violation = checkFile(path, source);
    if (violation) violations.push(violation);
  }
  return report(checked, violations);
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error('RuleKite: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
}
