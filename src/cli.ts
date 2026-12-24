#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { createFilter, isGenerated, readExcludes } from './config.js';
import { readBlobs, stagedFiles, stagedManifest } from './git.js';
import { report } from './reporter.js';
import { checkFile, type Violation } from './rules/max-file-lines.js';

const usage = 'Usage: rulekite check --staged';

function main(): number {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      staged: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(usage);
    console.log('Check staged source files against the 500-line limit (RK001).');
    return 0;
  }
  if (positionals.length !== 1 || positionals[0] !== 'check' || !values.staged) {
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
  process.exitCode = main();
} catch (error) {
  console.error('RuleKite: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
}
