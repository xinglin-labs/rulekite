# RuleKite

[![CI](https://github.com/xinglin-labs/rulekite/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/xinglin-labs/rulekite/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/xinglin-labs/rulekite/blob/main/LICENSE)

RuleKite checks the length of staged source files. By default, it blocks a commit if any file exceeds **500 physical lines**. It checks the exact content Git will commit, even when you stage only part of a file.

```text
RuleKite RK001 (max-file-lines) [error]: exceeded the 500-line limit.
  "src/components/Editor.tsx": 628 lines (+128)
  "src/hooks/useSearch.ts": 501 lines (+1)
Split the listed files and stage the changes again.
Commit blocked.
```

## Quick start

Use Node.js 22.18+ and a standard `node_modules` layout. Run this once at the Git root containing `package.json`.

```sh
pnpm dlx rulekite init
```

Review the diff and type **y** to apply it. Press Enter to cancel, or use `pnpm dlx rulekite init --dry-run` to preview the plan. RuleKite adds one development dependency, `rulekite`, and creates a minimal `rulekite.jsonc`. Commit the reviewed configuration and lockfile.

In a fresh clone, install dependencies as usual. For a pnpm project, run

```sh
pnpm install
pnpm exec rulekite doctor
```

Stage your changes and commit normally. To see the same check before committing, run `pnpm exec rulekite check --staged`.

## Who runs the check?

| Repository | What `init` does |
| --- | --- |
| No hook manager | Installs a native Git `pre-commit` hook that runs the local CLI. |
| Husky 9 | Appends the check to a simple `.husky/pre-commit` script. |
| Lefthook | Adds the check to a single YAML configuration under `pre-commit.jobs` or `pre-commit.commands`. |
| Custom hooks, multiple managers or ambiguous configuration | Stops for manual review. |

Husky and Lefthook keep their own installers. If you manage hooks yourself, run `./node_modules/.bin/rulekite check --staged` once, after any tools that re-stage files. Preserve the exit status of each check so failures block the commit.

### Diagnose and repair a checkout

| Command | When to use it |
| --- | --- |
| `pnpm exec rulekite doctor` | Check the local installation, hook and configuration without changing files or running project jobs. |
| `pnpm exec rulekite doctor --fix` | Restore a missing native hook and verify it. Install development dependencies first. |

A repeat install can skip lifecycle scripts. If the hook is missing, run `doctor --fix`. It preserves existing hooks and project files. For a missing Husky or Lefthook dispatcher, run the project's hook installer, then check again with `doctor`.

Git worktrees can share a native hook. It runs the CLI from the checkout where you commit and skips projects that do not declare RuleKite. Make sure your Git client can find Node.js on its PATH.

### Native hook installation

`init` detects pnpm, npm or Yarn Classic from the project manifest and lockfile. If dependencies need installing, it uses `--ignore-scripts` and installs the native hook explicitly. Rebuild other dependencies if they require install scripts.

| Package manager | Default for a new setup |
| --- | --- |
| pnpm 12.14+ | RuleKite's `postinstall` installs the hook. Project scripts stay unchanged. |
| Earlier pnpm, npm or Yarn Classic | A guarded `prepare` step runs after any existing command. Production installs can omit RuleKite. |

On pnpm 10 through 12.13, use `pnpm dlx rulekite init --auto-install` to keep project scripts unchanged. This disables the **whole project's side-effects cache**. On pnpm 12.14+, only RuleKite needs a cache exclusion.

Automatic installation requires a direct development dependency, `hooks.autoInstall: true` in `rulekite.jsonc` and pnpm build permission for RuleKite. The initializer configures these settings. For CLI-only use on pnpm versions that require a build decision, set `allowBuilds.rulekite: false`.

CI, production, archives without Git metadata and `RULEKITE=0` skip native setup.

## RK001 · max-file-lines

- Each added, modified or renamed regular file is checked at its staged destination. Unstaged edits, untouched files, deletions, symlinks and submodules are ignored.
- Blank lines and comments count. LF, CRLF and CR are line endings. A final line ending closes the last line. An empty file has zero lines.
- At the default limit, two 300-line files pass. A file reduced from 800 to 750 lines still fails. Split it into cohesive units and stage the result.
- `check --staged` only reads the index and Git objects. It never edits files, runs a formatter or stages changes.

### Default scope

RuleKite checks `.ts`, `.tsx`, `.js`, `.jsx`, `.css` and `.scss` files, including tests and configuration scripts. Other extensions such as Markdown, JSON, snapshots and lockfiles fall outside this list.

These conventions identify files to skip:

| Kind | Recognized names or markers |
| --- | --- |
| Generated and compiled output | Directories named `generated`, `__generated__`, `node_modules`, `.next`, `dist` or `coverage` |
| Third-party code | Directories named `vendor`, `vendored`, `third_party` or `third-party` |
| Migrations and snapshots | Directories named `migration`, `migrations` or `__snapshots__` |
| Generated files and snapshots | File names matching `*.generated.*`, `*.gen.*` or `*.snap.*` |
| Generator headers | A leading comment with a line starting with `@generated`, `Auto-generated`, `Auto generated` or `Code generated ... DO NOT EDIT` in the first 2 KiB |

## Configuration

Use an optional `rulekite.jsonc` at the Git root. The [bundled schema](./schema.json) provides editor completions. Comments and trailing commas are supported. Here is an example that warns above 350 lines and adds two exclusions.

```jsonc
{
  "$schema": "./node_modules/rulekite/schema.json",
  "files": {
    "exclude": ["src/legacy/"]
  },
  "rules": {
    "max-file-lines": {
      "level": "warn",
      "exclude": ["app/(internal)/[id]/fixtures/"],
      "options": { "max": 350 }
    }
  }
}
```

- `level` defaults to `"error"` (block the commit). Set it to `"warn"` to report and allow the commit or `"off"` to skip the check.
- `options.max` accepts a positive integer. The default is `500`. Files exactly at the limit pass.
- `files.exclude` applies to all rules. A rule's own `exclude` adds paths for that rule alone. Both lists extend the built-in exclusions.
- Keep any `hooks.autoInstall` setting created by `init`. This setting controls native hook installation.

Use repository-relative paths with forward slashes. A trailing slash includes the entire directory. Use `*` within one path segment or `**` across directories. Parentheses and square brackets are literal so Next.js route names work as written. Negated patterns and parent directory references are unsupported.

Stage configuration changes with `git add rulekite.jsonc`. The staged check reads the configuration from the Git index, including a previously committed file that has no new changes. A missing file uses defaults. An invalid file blocks the commit. The `init` and `doctor` commands read the working tree.

### Migrating from package.json

Move the top-level `rulekite.exclude` array to `files.exclude` and `rulekite.autoInstall` to `hooks.autoInstall` in `rulekite.jsonc`. Remove the top-level `rulekite` field from `package.json`, keep the dependency and installation scripts, and stage both files together. RuleKite reports old settings without rewriting them. Automatic hook installation skips invalid or legacy configuration.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Checks passed or only emitted warnings, doctor found no remaining issue, or initialization completed, was previewed or was cancelled. |
| 1 | A file exceeded the configured limit at the `error` level, or doctor reported an unresolved setup issue. |
| 2 | Invalid arguments, invalid configuration, Git error or setup failure. |

A nonzero staged check stops a normal commit through the configured hook. Local hooks can be bypassed. RuleKite does not enforce a server-side policy.

## Development

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
pnpm run check:package
node dist/cli.mjs check --staged
```

The test command builds the CLI and runs unit tests and Git integration tests in temporary repositories. Run `pnpm run build` to rebuild the CLI and both installation entry points. Run `pnpm run check:package 10.12.4 12.29.0` to test the tarball with extra consumer versions. The checks use a temporary loopback registry and real Git commits with native hooks, Husky 9.1.7 and Lefthook 2.3.3. CI exercises the package on Linux, macOS and Windows.

## License

[MIT](https://github.com/xinglin-labs/rulekite/blob/main/LICENSE) © 2026 xing-lin
