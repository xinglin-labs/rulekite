import type { CheckResult } from './rules/engine.js';

export function report({ checked, violations }: CheckResult): number {
  if (!violations.length) {
    const noun = checked === 1 ? 'file' : 'files';
    console.log(`RuleKite: ${checked} staged ${noun} checked. No violations.`);
    return 0;
  }
  for (const { id, name, level, summary, guidance, findings } of violations) {
    console.error(`RuleKite ${id} (${name}) [${level}]: ${summary}`);
    for (const { path, message } of findings) {
      console.error(`  ${JSON.stringify(path)}: ${message}`);
    }
    console.error(guidance);
  }
  if (violations.every(group => group.level === 'warn')) return 0;
  console.error('Commit blocked.');
  return 1;
}
