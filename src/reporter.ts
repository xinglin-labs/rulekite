import type { CheckResult } from './rules/engine.js';

export function report({ checked, directoryPaths = 0, violations }: CheckResult): number {
  if (!violations.length) {
    const scope = [];
    if (checked || !directoryPaths) scope.push(`${checked} staged ${checked === 1 ? 'file' : 'files'}`);
    if (directoryPaths) scope.push(`${directoryPaths} directory ${directoryPaths === 1 ? 'path' : 'paths'}`);
    console.log(`RuleKite: ${scope.join(' and ')} checked. No violations.`);
    return 0;
  }
  for (const { name, level, summary, guidance, findings } of violations) {
    console.error(`RuleKite [${level}] ${name}: ${summary}`);
    for (const { path, message } of findings) {
      console.error(`  ${JSON.stringify(path)}: ${message}`);
    }
    console.error(guidance);
  }
  if (violations.every(group => group.level === 'warn')) return 0;
  console.error('Commit blocked.');
  return 1;
}
