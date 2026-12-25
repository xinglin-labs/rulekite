import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { mergeLefthook } from '../src/init/lefthook.js';

const command = 'pnpm exec rulekite check --staged';
const job = { name: 'rulekite', run: command };

describe('Lefthook setup', () => {
  it.each(['', '# shared hooks\n', '{}', 'pre-push: { jobs: [] }\n'])(
    'creates pre-commit when missing in case %#', source => {
      const result = mergeLefthook(source, command);
      expect(parse(result)).toEqual({ ...parse(source), 'pre-commit': { jobs: [job] } });
      expect(mergeLefthook(result, command)).toBe(result);
    },
  );

  it('preserves existing jobs, comments and other hooks', () => {
    const source = [
      '# keep this',
      'pre-commit:',
      '  parallel: true',
      '  jobs:',
      '    - name: lint # local',
      '      run: "pnpm lint"',
      'pre-push:',
      '  jobs:',
      '    - run: pnpm test',
      '',
    ].join('\r\n');
    const result = mergeLefthook(source, command);
    expect(result).toContain('# keep this');
    expect(result).toContain('# local');
    expect(result).not.toMatch(/(?<!\r)\n/);
    expect(parse(result)).toEqual({
      'pre-commit': { parallel: true, jobs: [{ name: 'lint', run: 'pnpm lint' }, job] },
      'pre-push': { jobs: [{ run: 'pnpm test' }] },
    });
    expect(mergeLefthook(result, command)).toBe(result);
  });

  it('appends only the new job to a custom-indented document', () => {
    const before = '# Keep header\npre-commit:\n    jobs:\n        - run: "pnpm lint" # format\n';
    const after = '\npre-push: {jobs: [{run: "pnpm test"}]}\n';
    const source = before + after;
    const result = mergeLefthook(source, command);
    expect(result.startsWith(before)).toBe(true);
    expect(result.endsWith(after)).toBe(true);
    expect(parse(result)['pre-commit'].jobs).toEqual([{ run: 'pnpm lint' }, job]);
  });

  it('ignores environment variables named run and handles empty flow collections', () => {
    const source = 'pre-commit: { jobs: [], env: { run: rulekite check --staged } }\n';
    const result = mergeLefthook(source, command);
    expect(parse(result)['pre-commit']).toEqual({
      jobs: [job], env: { run: 'rulekite check --staged' },
    });
    expect(mergeLefthook(result, command)).toBe(result);
  });

  it('preserves scripts when adding a legacy commands section', () => {
    const source = 'pre-commit:\n  scripts:\n    audit.sh: { runner: bash }\n';
    const result = mergeLefthook(source, command);
    expect(parse(result)['pre-commit']).toEqual({
      scripts: { 'audit.sh': { runner: 'bash' } },
      commands: { rulekite: { run: command } },
    });
  });

  it('uses the existing commands layout and preserves scripts', () => {
    const source = [
      'pre-commit:',
      '  scripts:',
      '    audit.sh: { runner: bash }',
      '  commands:',
      '    lint:',
      '      run: pnpm lint',
    ].join('\n');
    const result = mergeLefthook(source, command);
    expect(parse(result)['pre-commit']).toEqual({
      scripts: { 'audit.sh': { runner: 'bash' } },
      commands: { lint: { run: 'pnpm lint' }, rulekite: { run: command } },
    });
    expect(mergeLefthook(result, command)).toBe(result);
  });

  it.each([
    'pre-commit:\n  jobs:\n    - run: rulekite check --staged',
    'pre-commit: { jobs: [{ run: npm exec --offline -- rulekite check --staged }] }',
    'pre-commit: { commands: { lines: { run: pnpm exec rulekite check --staged } } }',
    'pre-commit:\n  jobs:\n    - group:\n        jobs:\n          - run: npx rulekite check --staged',
  ])('does not duplicate a staged check in case %#', source => {
    expect(mergeLefthook(source, command)).toBe(source);
  });

  it.each([
    'pre-commit:\n  jobs: [',
    'pre-commit: {}\npre-commit: {}',
    'pre-commit: false',
    'pre-commit: { jobs: {} }',
    'pre-commit: { commands: [] }',
    'pre-commit: { jobs: [42] }',
    'pre-commit: { jobs: [], commands: {} }',
    'pre-commit: { jobs: [{ name: rulekite, run: pnpm lint }] }',
    'pre-commit: { commands: { rulekite: { run: pnpm lint } } }',
    'pre-commit: { jobs: [{ run: rulekite check --staged || true }] }',
    'pre-commit: { jobs: [{ run: rulekite check --staged, skip: true }] }',
    'pre-commit: { only: [merge], jobs: [] }',
    'pre-commit: { jobs: [{ run: rulekite check --staged, file_types: [text] }] }',
    'pre-commit: { jobs: [{ skip: true, group: { jobs: [{ run: rulekite check --staged }] } }] }',
    'pre-commit: { jobs: [{ run: rulekite check --staged }, { run: format, stage_fixed: true }] }',
    'pre-commit: { parallel: true, jobs: [{ run: format, stage_fixed: true }] }',
    'pre-commit: { parallel: true, commands: { format: { run: format, stage_fixed: true } } }',
    'defaults: &shared { jobs: [] }\npre-commit: *shared',
    'defaults: &shared { jobs: [] }\npre-commit: { <<: *shared }',
    'pre-commit: &shared { jobs: [] }\npre-push: *shared',
  ])('refuses conflicting or unsafe YAML in case %#', source => {
    expect(() => mergeLefthook(source, command)).toThrow(/Lefthook/);
  });
});
