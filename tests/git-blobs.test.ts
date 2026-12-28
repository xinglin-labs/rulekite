import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { useStagedRepo } from './staged-repo.js';

const { path, stage, check, git } = useStagedRepo();

describe('staged Git blob batches', () => {
  it('handles over 128 MiB of repeated content and still checks the last file', () => {
    const cwd = path('.');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd, env, encoding: 'utf8', input: '// @generated\n' + ' '.repeat(130 * 1024),
    }).trim();
    const input = Array.from({ length: 1024 }, (_, i) => '100644 ' + oid + '\tlib/file-' + i + '.ts\n').join('');
    execFileSync('git', ['update-index', '--index-info'], { cwd, env, input });
    git('commit', '-qm', 'Add generated modules');
    stage('src/view.tsx', 'export default <p><div/></p>');
    const result = check();
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain('<div> inside <p>');
  });

  it('handles distinct objects across batches and an oversized single blob', () => {
    for (const size of [5, 6, 9]) {
      stage('part-' + size + '.ts', '// @generated\n' + ' '.repeat(size * 1024 * 1024));
    }
    stage('a.ts', 'export const a=1;\nexport const b=2;');
    stage('z.ts', 'export const c=3;\nexport const d=4;');
    stage('rulekite.jsonc', '{"rules":{"max-file-lines":{"options":{"max":1}}}}');
    const result = check();
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain('"a.ts"');
    expect(result.output).toContain('"z.ts"');
    expect(result.output).not.toContain('part-');
  });
});
