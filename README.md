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

## Who runs the check?

By default, `init` adds just **one development dependency**, `rulekite`. It uses an existing hook manager when present. You can also install the CLI alone and call `rulekite check --staged` from your own workflow.

| Repository | What `init` proposes |
| --- | --- |
| No hook manager | Create a local executable Git `pre-commit` hook. No Lefthook config or additional hook package is needed. |
| Husky 9 | Append the check to a simple `.husky/pre-commit` script after the existing commands. |
| Lefthook | Append a check to the existing YAML `pre-commit.jobs` or `commands` list. |
| Custom hooks, multiple managers or ambiguous configuration | Stop for manual review. Keep your existing hook and run the check once, after commands that can re-stage files. |

If dependencies need installing, `init` uses `--ignore-scripts` and may update the lockfile. Run your usual rebuild command if another dependency needs a build step. RuleKite installs its own native hook explicitly. For an existing manager, keep its installer and build permissions and check its activation with `doctor`.

### Native hook installation

The hook lives in Git's local hooks directory. Git worktrees can share this file. At commit time it looks for the CLI in the current checkout, skips projects without a RuleKite dependency and stops with an error if a project declares RuleKite but lacks the CLI. Make sure Node.js is on the Git client's PATH, including in GUI applications.

| Project | Installer for new clones |
| --- | --- |
| New setup on pnpm 12.14+ | RuleKite's own `postinstall`. Project scripts stay unchanged. |
| Older pnpm, npm or Yarn Classic | A guarded `prepare` step runs after the project's existing command. Production installs can omit RuleKite. |
| Existing RuleKite `prepare` | Keep the current installer until you explicitly migrate. |

Automatic mode requires `rulekite.autoInstall: true` in the root `package.json` and a direct RuleKite development dependency. On pnpm 12.14+, `init` also adds these settings to `pnpm-workspace.yaml` so each checkout can run the installer even with a shared store.

```yaml
allowBuilds:
  rulekite: true
sideEffectsCache:
  exclude:
    - rulekite
```

To opt in on pnpm 10 through 12.13 or migrate a recognized RuleKite setup command at the end of `prepare`, preview the change first.

```sh
pnpm dlx rulekite init --auto-install --dry-run
pnpm dlx rulekite init --auto-install
```

On those older pnpm versions, opting in disables the **whole project's side-effects cache**. This may increase rebuild time. The default `prepare` mode keeps cache settings intact. With `prepare`, an external manager or CLI-only usage, recent pnpm versions can require an explicit build decision. Use `allowBuilds.rulekite: false` to decline the package installer. The initializer records this where supported and preserves existing build decisions.

### Diagnose and repair a checkout

```sh
pnpm exec rulekite doctor
pnpm exec rulekite doctor --fix
```

`doctor` checks the project declaration, local CLI, selected manager and hook configuration without changing files or running pre-commit jobs. It reports missing or conflicting setup with exit code 1. Use a real commit to verify the behavior of project-specific scripts.

`doctor --fix` can create a missing native hook and verify it again. It leaves modified hooks, custom hook paths, configured pre-commit events, symlinks, external managers and project files untouched. It never installs dependencies. Use `init` for reviewed configuration changes. The lower-level `setup` command remains available for install scripts.

CI, production, archives without Git metadata and `RULEKITE=0` skip native setup. A package manager can also skip lifecycle scripts with `--ignore-scripts` or when dependencies are already installed. A repeat install may therefore leave a missing hook unresolved.

### Existing Husky and Lefthook projects

Keep the existing manager as the only owner of Git hooks. For Husky 9, use the standard `.husky/_` hooks path. For Lefthook, use a single YAML config. If the dispatcher is missing, run the project's existing Husky setup or `pnpm exec lefthook install pre-commit`, then run `doctor` again.

For custom scripts, review the control flow and ensure every earlier failure still blocks the commit. Place the following command last in a shell hook, or use it as the `run` value of a Lefthook job. Run formatters that re-stage files first, in sequence.

```sh
./node_modules/.bin/rulekite check --staged
```

When upgrading a 0.3 project that already uses Lefthook, choose one owner before enabling 0.4. To keep Lefthook, remove the RuleKite installer from `prepare` or disable `rulekite.autoInstall`, keep the existing staged check and ensure Lefthook installs its dispatcher. To switch to native hooks, first review all jobs and remove the old manager and its hook only if nothing else uses them. RuleKite never deletes another manager's hooks.

On the first commit in a new repository, Lefthook 2.3.3 can fail to stash partially staged changes before running any jobs. For that initial commit, stage complete files. You can run `pnpm exec rulekite check --staged` directly to inspect the index at any time.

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
