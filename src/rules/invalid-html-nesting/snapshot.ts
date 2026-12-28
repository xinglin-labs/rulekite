import { createFilter, isGenerated } from '../../config.js';
import { indexMayContain, readBlobs, type Entry, type stagedChanges } from '../../git.js';
import type { SourceFile } from '../engine.js';
import { parseScript, type Program } from '../path-case/scripts.js';
import { createGraph } from './graph.js';
import { isScript } from './graph/settings.js';

const settingsFile = /(?:^|\/)(?:package|[tj]sconfig[^/]*)\.json$/i;
const scriptPatterns = ['ts', 'cts', 'mts', 'js', 'cjs', 'mjs'].map(ext => ':(top,icase)*.' + ext);

export type Changes = ReturnType<typeof stagedChanges>;

// The staged file rules run first. Share their inputs with the module graph
// for this check only, without retaining the Git output buffers.
export class StagedScripts {
  private readonly relevant;
  private readonly captured = new Set<string>();
  private readonly sources = new Map<string, string>();
  private readonly programs = new Map<string, Program>();

  constructor(exclude: string[]) {
    this.relevant = createFilter(exclude, path => isScript(path) || settingsFile.test(path));
  }

  capture({ path, source }: SourceFile) {
    if (!this.relevant(path)) return;
    this.captured.add(path);
    if (!isGenerated(source)) this.sources.set(path, source.toString('utf8'));
  }

  parsed = (path: string, program: Program) => {
    if (this.sources.has(path) && this.programs.size < 64) this.programs.set(path, program);
  };

  parse = (path: string, text: string) => this.programs.get(path) ?? parseScript(path, text);

  snapshot(changes: Changes, index: () => readonly Entry[]) {
    const staged = changes.entries.filter(entry => this.relevant(entry.path));
    const replaced = changes.previous.filter(entry => this.relevant(entry.path));
    if (!staged.length && !replaced.length) return;
    const files = index().filter(entry => this.relevant(entry.path));
    const pending = files.filter(entry => !this.captured.has(entry.path));

    // TypeScript without JSX can still construct elements. Look for factory
    // imports in the index, and check plain JS for real JSX before skipping TS.
    if (!files.some(entry => /\.[jt]sx$/i.test(entry.path)) &&
        !indexMayContain(['createElement', 'jsx-runtime', 'jsx-dev-runtime'], scriptPatterns)) {
      const js = pending.filter(entry => /\.[cm]?js$/i.test(entry.path));
      for (const file of readBlobs(js)) this.capture(file);
      const graph = createGraph(this.sources, this.parse);
      if (![...this.sources.keys()].some(path => graph.isWeb(path))) return;
    }
    for (const file of readBlobs(pending.filter(entry => !this.captured.has(entry.path)))) this.capture(file);

    // Reconstruct HEAD from the old side of the raw diff, including deletions.
    const before = new Map(this.sources);
    for (const { path } of staged) before.delete(path);
    for (const { path, source } of readBlobs(replaced)) {
      if (!isGenerated(source)) before.set(path, source.toString('utf8'));
    }
    return { current: this.sources, before, edited: new Set(staged.map(s => s.path)) };
  }
}
