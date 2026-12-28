import { assertNoLegacyConfig, isGenerated, readConfig, type Level } from '../config.js';
import { headDirectories, indexedFiles, readBlobs, type Entry, stagedChanges, stagedSettings } from '../git.js';
import { report } from '../reporter.js';
import { assetPathCase } from './asset-path-case/index.js';
import { importPathCase } from './import-path-case/index.js';
import { invalidHtmlNesting, StagedScripts } from './invalid-html-nesting/index.js';
import { lowercaseDirectories, projectMarkerPatterns } from './lowercase-directories.js';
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

type Config = ReturnType<typeof readConfig>;

function exclusionsFor(config: Config, rule: { exclude: string[] }) {
  return [...config.files.exclude, ...rule.exclude];
}

export function enabledFileRules(
  config: Config, readPaths: () => Iterable<string>, scripts?: StagedScripts,
): FileRule[] {
  const active: FileRule[] = [];
  const context = createPathContext(readPaths, scripts?.parsed);
  const imports = config.rules['import-path-case'];
  const lines = config.rules['max-file-lines'];
  const assets = config.rules['asset-path-case'];
  if (lines.level !== 'off') {
    active.push(maxFileLines(lines.options.max, lines.level, exclusionsFor(config, lines)));
  }
  if (assets.level !== 'off') {
    active.push(assetPathCase(assets.options, assets.level, exclusionsFor(config, assets), context));
  }
  if (imports.level !== 'off') {
    active.push(importPathCase(imports.options.aliases, imports.level, exclusionsFor(config, imports), context));
  }
  return active;
}

export function runRules(
  files: Iterable<SourceFile>, active: readonly FileRule[],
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
  const changes = stagedChanges();
  const { entries: staged, omitted } = changes;
  const { manifest, config, markers } = stagedSettings(omitted, projectMarkerPatterns(staged));
  if (manifest !== undefined) assertNoLegacyConfig(manifest);
  const settings = readConfig(config);
  const directories = settings.rules['lowercase-directories'];
  const nesting = settings.rules['invalid-html-nesting'];
  let index: Entry[] | undefined;
  const files = () => index ??= [...indexedFiles(omitted)];
  const scripts = nesting.level === 'off' ? undefined : new StagedScripts(exclusionsFor(settings, nesting));
  const rules = enabledFileRules(settings, () => files().map(entry => entry.path), scripts);
  if (!rules.length && directories.level === 'off' && nesting.level === 'off') return report({ checked: 0, violations: [] });

  // Directory checks use the staged paths, including files no content rule reads.
  const entries = staged.filter(entry => rules.some(rule => rule.matches(entry.path)));
  function* inputs() {
    for (const file of readBlobs(entries)) {
      scripts?.capture(file);
      yield file;
    }
  }
  const result = runRules(inputs(), rules);
  if (scripts && nesting.level !== 'off') {
    const html = invalidHtmlNesting(changes, nesting.level, scripts, files);
    if (html) {
      for (const path of html.checked) if (!rules.some(rule => rule.matches(path))) result.checked++;
      if (html.rule.findings.length) result.violations.push(html.rule);
    }
  }
  if (directories.level !== 'off') {
    const { directoryPaths, ...group } = lowercaseDirectories(
      staged, exclusionsFor(settings, directories), headDirectories, markers, manifest,
    );
    result.directoryPaths = directoryPaths;
    if (group.findings.length) result.violations.push({ ...group, level: directories.level });
  }
  return report(result);
}
