import { MAX_LINES, type Violation } from './rules/max-file-lines.js';

export function report(checked: number, violations: Violation[]): number {
  if (!violations.length) {
    const noun = checked === 1 ? 'file' : 'files';
    console.log(`RuleKite: ${checked} staged ${noun} checked. No violations.`);
    return 0;
  }
  console.error(`RuleKite RK001: exceeded the ${MAX_LINES}-line limit.`);
  for (const { path, lines } of violations) {
    console.error(`  ${JSON.stringify(path)}: ${lines} lines (+${lines - MAX_LINES})`);
  }
  console.error('Commit blocked. Split the listed files and stage the changes again.');
  return 1;
}
