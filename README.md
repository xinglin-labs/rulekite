# RuleKite

[![CI](https://github.com/xinglin-labs/rulekite/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/xinglin-labs/rulekite/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/xinglin-labs/rulekite/blob/main/LICENSE)

RuleKite blocks a commit if any staged source file exceeds **500 physical lines**. It checks the exact content Git will commit, even when you stage only part of a file.

```text
RuleKite RK001: exceeded the 500-line limit.
  "src/components/Editor.tsx": 628 lines (+128)
  "src/hooks/useSearch.ts": 501 lines (+1)
Commit blocked. Split the listed files and stage the changes again.
```

## Quick start

Use Node.js 22.18+ and a standard `node_modules` layout. Run this once at the Git root containing `package.json`.

```sh
pnpm dlx rulekite init
```

Review the diff and type **y** to apply it. Press Enter to cancel, or use `pnpm dlx rulekite init --dry-run` to preview the plan. RuleKite adds one development dependency, `rulekite`. Commit the reviewed configuration and lockfile.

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

Automatic installation requires a direct development dependency, `rulekite.autoInstall: true` in `package.json` and pnpm build permission for RuleKite. The initializer configures these settings. For CLI-only use on pnpm versions that require a build decision, set `allowBuilds.rulekite: false`.

CI, production, archives without Git metadata and `RULEKITE=0` skip native setup.

## RK001 · What counts

- Each added, modified or renamed regular file is checked at its staged destination. Unstaged edits, untouched files, deletions, symlinks and submodules are ignored.
- Blank lines and comments count. LF, CRLF and CR are line endings. A final line ending closes the last line. An empty file has zero lines.
- Two 300-line files pass. A file reduced from 800 to 750 lines still fails. Split it into cohesive units and stage the result.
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

### Additional exclusions

For other naming conventions, add `rulekite.exclude` to the root `package.json`. Stage that change so the CLI can read it.

```json
{
  "rulekite": {
    "exclude": [
      "src/legacy/**",
      "src/widgets/OldEditor.tsx",
      "app/(internal)/[id]/fixtures/"
    ]
  }
}
```

Use repository-relative paths with forward slashes. A trailing slash includes the entire directory. Use `*` within one path segment or `**` across directories. Parentheses and square brackets are literal so Next.js route names work as written. Exclusions add to the defaults. Negated patterns and parent directory references are unsupported.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Checks passed, doctor found no remaining issue, or initialization completed, was previewed or was cancelled. |
| 1 | At least one file exceeded 500 lines, or doctor reported an unresolved setup issue. |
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
