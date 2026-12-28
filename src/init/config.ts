import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { read } from './managers.js';

const configName = 'rulekite.jsonc';
export const configPathspec = ':(top,literal,icase)' + configName;

export function assertConfigName(name: string) {
  if (name !== configName && name.toLowerCase() === configName) {
    throw new Error('Unexpected config name ' + JSON.stringify(name) +
      '. Use exactly rulekite.jsonc at the Git root. Rename or remove conflicting files and stage the change.');
  }
}

export function readWorkingConfig(root = '.') {
  // A case-insensitive filesystem can open a name that Git will not commit.
  // Check both spellings but continue to read configuration from the checkout.
  for (const name of readdirSync(root)) assertConfigName(name);
  const tracked = execFileSync('git', ['ls-files', '--full-name', '-z', '--', configPathspec], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const name of tracked.split('\0')) assertConfigName(name);
  return read(join(root, configName));
}
