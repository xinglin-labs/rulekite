import type { CheckResult } from './rules/engine.js';

export function report({ checked, failures }: CheckResult): number {
  if (!failures.length) {
    const noun = checked === 1 ? 'file' : 'files';
    console.log(`RuleKite: ${checked} staged ${noun} checked. No violations.`);
    return 0;
  }
  for (const { id, summary, guidance, findings } of failures) {
    console.error(`RuleKite ${id}: ${summary}`);
    for (const { path, message } of findings) {
      console.error(`  ${JSON.stringify(path)}: ${message}`);
    }
    console.error(`Commit blocked. ${guidance}`);
  }
  return 1;
}
