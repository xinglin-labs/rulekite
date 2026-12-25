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

Use Node.js 22.18 or later. From the Git repository root containing `package.json`, run

```sh
pnpm dlx rulekite init
```

Review the configuration diff, install command, lockfile and local hook path. Type **y** to apply the changes. Press Enter to cancel. For a preview without a prompt, use `pnpm dlx rulekite init --dry-run`.

RuleKite detects pnpm, npm or Yarn Classic from `packageManager` and the lockfile. Run it at the Git root with a standard `node_modules` layout. Commit the reviewed project files and lockfile. Each developer then runs their usual dependency install in a fresh checkout.

### How hooks are installed

| Project | Default behavior |
| --- | --- |
| New project on pnpm 12.14+ | The `rulekite` package installs the hook. Project scripts stay unchanged. |
| pnpm before 12.14, npm or Yarn Classic | A guarded `prepare` step runs after the project's existing command. |
| Existing RuleKite `prepare` | Keep the current installer until you explicitly migrate. |
| CLI only or existing Husky hook | Skip `init`. Run `pnpm exec rulekite check --staged` directly. |

`init` adds the local `rulekite` and `lefthook` development dependencies, merges a staged check into Lefthook YAML, and shows the planned install command. It installs missing dependencies with `--ignore-scripts`, then validates and installs the hook explicitly. Run your usual rebuild command if another dependency needs a build step.

In automatic mode, `init` sets `rulekite.autoInstall` to `true` in the root `package.json`. This flag is opt-in. Only the project's own direct RuleKite development dependency can install the hook. In a new pnpm 12.14+ project, `init` adds these settings to `pnpm-workspace.yaml`:

```yaml
allowBuilds:
  rulekite: true
  lefthook: false
sideEffectsCache:
  exclude:
    - rulekite
```

This lets RuleKite run its installer in each fresh clone, even with a shared store. Lefthook provides the executable. Its separate installer stays disabled. Invalid YAML, a missing check or a conflicting hook fails automatic installation. RuleKite leaves custom hooks in place. Resolve the conflict and reinstall.

### Upgrade from 0.2 or switch modes

Preview migration with the latest CLI before updating a dependency in isolation.

```sh
pnpm dlx rulekite init --auto-install --dry-run
pnpm dlx rulekite init --auto-install
```

The migration removes a recognized RuleKite setup command at the end of `prepare`, preserving earlier commands. Review ambiguous scripts manually. On pnpm 10 through 12.13, explicitly opting in disables the **whole project's side-effects cache**. This may increase rebuild time. The default `prepare` mode keeps the cache settings intact.

If you keep `prepare` or use only the CLI, recent pnpm versions may require an explicit build decision for the new package lifecycle script. Set `allowBuilds.rulekite` to `false` in the existing `pnpm-workspace.yaml` before installing or upgrading. This avoids `ERR_PNPM_IGNORED_BUILDS` without granting build access. In compatibility mode, `init` records that decision where supported. Projects with custom build permissions should review their policies manually.

### Restore a missing hook

CI, production-only installs, archives without Git metadata and `LEFTHOOK=0` skip automatic setup. With `--ignore-scripts`, the package manager suppresses installation scripts. A repeat install may also skip a package that is already present. Restore a deleted hook after installing development dependencies with

```sh
pnpm exec rulekite setup
```

## Configure Lefthook manually

If you manage hooks manually, set both `allowBuilds.rulekite` and `allowBuilds.lefthook` to `false` on recent pnpm versions. Install the tools with `pnpm add -D rulekite lefthook`. Add this job to `lefthook.yml` at the repository root. If a `pre-commit.jobs` list already exists, append the job to that list.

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

The test command builds the CLI and runs unit tests and Git integration tests in temporary repositories. Run `pnpm run build` to rebuild the CLI and both installation entry points. Run `pnpm run check:package 10.12.4 12.29.0` to test the tarball with extra consumer versions. The checks use a temporary loopback registry and real Git commits. CI exercises the package on Linux, macOS and Windows.

## License

[MIT](https://github.com/xinglin-labs/rulekite/blob/main/LICENSE) © 2026 xing-lin
