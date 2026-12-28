import { assertNoLegacyConfig, isGenerated, readConfig, type Level } from '../config.js';
import { headDirectories, indexedPaths, readBlobs, stagedFiles, stagedSettings } from '../git.js';
import { report } from '../reporter.js';
import { assetPathCase } from './asset-path-case/index.js';
import { importPathCase } from './import-path-case/index.js';
import { lowercaseDirectories } from './lowercase-directories.js';
import { maxFileLines } from './max-file-lines.js';
import { createPathContext } from './path-case/references.js';

export interface SourceFile {
  path: string;
  source: Buffer;
}

interface RuleInfo {
  name: string;
  level: Exclude<Level, 'off'>;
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
  directoryPaths?: number;
  violations: (RuleInfo & { findings: Finding[] })[];
}

function enabledFileRules(config: ReturnType<typeof readConfig>): FileRule[] {
  const active: FileRule[] = [];
  const context = createPathContext(indexedPaths);
  const imports = config.rules['import-path-case'];
  const lines = config.rules['max-file-lines'];
  const assets = config.rules['asset-path-case'];
  if (lines.level !== 'off') {
    active.push(maxFileLines(lines.options.max, lines.level, [...config.files.exclude, ...lines.exclude]));
  }
  if (assets.level !== 'off') {
    active.push(assetPathCase(assets.options, assets.level, [...config.files.exclude, ...assets.exclude], context));
  }
  if (imports.level !== 'off') {
    active.push(importPathCase(imports.options.aliases, imports.level, [...config.files.exclude, ...imports.exclude], context));
  }
  return active;
}

export function runRules(
  files: Iterable<SourceFile>, active: readonly FileRule[] = enabledFileRules(readConfig()),
): CheckResult {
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
  const violations = groups
    .filter(group => group.findings.length)
    .map(({ rule: { name, level, summary, guidance }, findings }) =>
      ({ name, level, summary, guidance, findings }));
  return { checked, violations };
}

export function checkStaged(): number {
  const { manifest, config } = stagedSettings();
  if (manifest !== undefined) assertNoLegacyConfig(manifest);
  const settings = readConfig(config);
  const rules = enabledFileRules(settings);
  const directories = settings.rules['lowercase-directories'];
  if (!rules.length && directories.level === 'off') return report({ checked: 0, violations: [] });

  const staged = stagedFiles();
  // Directory checks use the staged paths, including files no content rule reads.
  const entries = staged.filter(entry => rules.some(rule => rule.matches(entry.path)));
  const result = runRules(readBlobs(entries), rules);
  if (directories.level !== 'off') {
    const { directoryPaths, ...group } = lowercaseDirectories(
      staged, [...settings.files.exclude, ...directories.exclude], headDirectories,
    );
    result.directoryPaths = directoryPaths;
    if (group.findings.length) result.violations.push({ ...group, level: directories.level });
  }
  return report(result);
}
