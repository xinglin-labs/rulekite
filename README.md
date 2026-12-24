# RuleKite

[![CI](https://github.com/xing-lin/rulekite/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/xing-lin/rulekite/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/xing-lin/rulekite/blob/main/LICENSE)

RuleKite blocks a commit if any staged source file exceeds **500 physical lines**. It checks the exact content Git will commit, even when you stage only part of a file.

```text
RuleKite RK001: exceeded the 500-line limit.
  "src/components/Editor.tsx": 628 lines (+128)
  "src/hooks/useSearch.ts": 501 lines (+1)
Commit blocked. Split the listed files and stage the changes again.
```

## Quick start

Use Node.js 22.18 or later. From the Git repository root containing `package.json`, run

```sh
pnpm dlx rulekite init
```

Review the configuration diff, install command, lockfile and local hook path. Type **y** to apply the changes. Press Enter to cancel. For a preview without a prompt, use `pnpm dlx rulekite init --dry-run`.

RuleKite detects pnpm, npm or Yarn Classic from `packageManager` and the lockfile. The project needs a local `node_modules` directory after installation. On approval, RuleKite

1. Adds missing `rulekite` and `lefthook` development dependencies and appends a guarded setup step to `scripts.prepare`. Existing scripts run first on subsequent installs.
2. Adds one staged check to the existing Lefthook YAML or creates `lefthook.yml`. Where needed, it sets `allowBuilds.lefthook: false` in `pnpm-workspace.yaml` so the project controls hook installation.
3. Installs dependencies with `--ignore-scripts`, validates the configuration and installs the missing pre-commit hook. If other dependencies require build scripts, run your normal install or rebuild command as well.

Review and commit the project files and lockfile. The hook lives in Git's local hooks directory. On a fresh checkout, a normal development install runs `prepare` and restores the hook. The setup step skips CI, production, missing dev dependencies, checkouts without Git metadata and `LEFTHOOK=0`. If install scripts are disabled, run `pnpm exec rulekite setup` to restore a missing hook manually.

Running `init` again keeps a matching check. If a custom hook, Husky, conflicting lockfiles or an ambiguous script prevents a safe merge, RuleKite stops before applying changes. For Husky, install `rulekite` as a development dependency and add the following command to your existing pre-commit hook. You can also run it directly after staging files.

```sh
pnpm exec rulekite check --staged
```

## Configure Lefthook manually

Install the tools with `pnpm add -D rulekite lefthook`. Add this job to `lefthook.yml` at the repository root. If a `pre-commit.jobs` list already exists, append the job to that list.

```yaml
pre-commit:
  jobs:
    - name: rulekite
      run: pnpm exec rulekite check --staged
```

Install the hook, stage a file and run the job:

```sh
pnpm exec lefthook install
pnpm exec lefthook run pre-commit --job rulekite
```

Normal commits now run the check. RuleKite reads the Git index directly. No file arguments are required. Run formatters that re-stage files **before** RuleKite so it sees the final content.

On the very first commit in a new repository, Lefthook 2.3.3 can fail to stash partially staged changes before it runs any jobs. For that initial commit, stage only complete files. You can run `pnpm exec rulekite check --staged` directly to inspect the index at any time.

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
| 0 | Checks passed, no files matched, or initialization completed, was previewed or was cancelled. |
| 1 | At least one file exceeded 500 lines. All violations are listed. |
| 2 | Invalid arguments, invalid configuration, Git error or setup failure. |

A nonzero result stops a normal commit through Lefthook. Local hooks can be bypassed. RuleKite does not enforce a server-side policy.

## Development

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
pnpm run check:package
node dist/cli.mjs check --staged
```

The test command builds the CLI and runs unit tests and Git integration tests in temporary repositories. Run `pnpm run build` to rebuild only the executable.

## License

[MIT](https://github.com/xing-lin/rulekite/blob/main/LICENSE) © 2026 xing-lin
