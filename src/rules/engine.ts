import { createFilter, isGenerated, readExcludes } from '../config.js';
import { readBlobs, stagedFiles, stagedManifest } from '../git.js';
import { report } from '../reporter.js';
import { maxFileLines } from './max-file-lines.js';

interface SourceFile {
  path: string;
  source: Buffer;
}

interface RuleInfo {
  id: string;
  summary: string;
  guidance: string;
}

export interface FileRule extends RuleInfo {
  matches(path: string): boolean;
  check(file: SourceFile): readonly string[];
}

interface Finding {
  path: string;
  message: string;
}

export interface CheckResult {
  checked: number;
  failures: (RuleInfo & { findings: Finding[] })[];
}

const rules: readonly FileRule[] = [maxFileLines];

export function runRules(files: Iterable<SourceFile>, active = rules): CheckResult {
  const groups = active.map(rule => ({
    rule,
    findings: [] as Finding[],
  }));
  let checked = 0;
  for (const file of files) {
    if (isGenerated(file.source)) continue;
    let matched = false;
    for (const { rule, findings } of groups) {
      if (!rule.matches(file.path)) continue;
      matched = true;
      for (const message of rule.check(file)) {
        findings.push({ path: file.path, message });
      }
    }
    if (matched) checked++;
  }
  const failures = groups
    .filter(group => group.findings.length)
    .map(({ rule: { id, summary, guidance }, findings }) => ({ id, summary, guidance, findings }));
  return { checked, failures };
}

export function checkStaged(): number {
  // Filter paths before asking Git for blobs. Each matching file is read only once.
  const include = createFilter(readExcludes(stagedManifest()), path => rules.some(rule => rule.matches(path)));
  const entries = stagedFiles().filter(entry => include(entry.path));
  return report(runRules(readBlobs(entries)));
}
