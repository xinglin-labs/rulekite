# RuleKite

[![CI](https://github.com/xinglin-labs/rulekite/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/xinglin-labs/rulekite/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/xinglin-labs/rulekite/blob/main/LICENSE)

RuleKite runs five checks before a commit. The defaults block source files over **500 physical lines**, new or renamed directories containing uppercase letters or spaces, incorrect path casing in asset references or module imports, and invalid HTML nesting in React web components. It checks the exact content Git will commit, even when you stage only part of a file. Intent-to-add placeholders (`git add -N`) are excluded from staged settings and lookup targets.

```text
RuleKite [error] max-file-lines: exceeded the 500-line limit.
  "src/components/Editor.tsx": 628 lines (+128)
  "src/hooks/useSearch.ts": 501 lines (+1)
Split the listed files and stage the changes again.
Commit blocked.
```

## Quick start

Upgrading from 0.4.0? [Migrate your configuration](#migrating-from-packagejson) before upgrading the dependency.

Use Node.js 22.18+ and a standard `node_modules` layout. Run this once at the Git root containing `package.json`.

```sh
pnpm dlx rulekite init
```

Review the diff and type **y** to apply it. Press Enter to cancel, or use `pnpm dlx rulekite init --dry-run` to preview the plan. RuleKite adds one development dependency, `rulekite`, and creates a minimal `rulekite.jsonc`. Commit the reviewed configuration and lockfile. If Git ignores the new configuration, `init` warns you. Review the ignore rule or explicitly stage the file with `git add -f rulekite.jsonc`. Fresh clones need the configuration for automatic hook installation.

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

RuleKite preserves the native hook installed by 0.4.0. That hook cannot dispatch checks when `package.json` is marked with `git add -N`. With that hook, leave the manifest untracked or stage the intended contents.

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

## max-file-lines

- Each added, modified or renamed regular file is checked at its staged destination. Unstaged edits, untouched files, deletions, symlinks and submodules are ignored.
- Blank lines and comments count. LF, CRLF and CR are line endings. A final line ending closes the last line. An empty file has zero lines.
- At the default limit, two 300-line files pass. A file reduced from 800 to 750 lines still fails. Split it into cohesive units and stage the result.
- `check --staged` only reads the index and Git objects. It never edits files, runs a formatter or stages changes.

### Default scope

`max-file-lines` and `asset-path-case` check `.ts`, `.tsx`, `.js`, `.jsx`, `.css` and `.scss` files, including tests and configuration scripts. See [import-path-case](#import-path-case) for its JavaScript and TypeScript file types.

The rules that read file contents skip source files that match these conventions. [lowercase-directories](#lowercase-directories) uses only the path exclusions.

| Kind | Recognized names or markers |
| --- | --- |
| Generated and compiled output | Directories named `generated`, `__generated__`, `node_modules`, `.next`, `dist` or `coverage` |
| Third-party code | Directories named `vendor`, `vendored`, `third_party` or `third-party` |
| Migrations and snapshots | Directories named `migration`, `migrations` or `__snapshots__` |
| Generated files and snapshots | File names matching `*.generated.*`, `*.gen.*` or `*.snap.*` |
| Generator headers | A leading comment with a line starting with `@generated`, `Auto-generated`, `Auto generated` or `Code generated ... DO NOT EDIT` in the first 2 KiB |

## asset-path-case

A reference that works on a case-insensitive laptop can fail after deployment. RuleKite compares the full path, including directory names and the extension, against regular files in the Git index. Asset file names can contain uppercase letters and spaces.

For a tracked file named `public/icons/Logo.svg`, `/icons/Logo.svg` passes. A reference to `/icons/logo.svg` produces a message with a line, column and suggested spelling.

```text
RuleKite [error] asset-path-case: asset paths differ in case and may fail on case-sensitive hosts.
  "src/page.tsx": 1:15 "/icons/logo.svg" differs from "public/icons/Logo.svg" in Git. Use "/icons/Logo.svg".
Match the exact paths in Git and stage the corrected references.
Commit blocked.
```

| Reference | Resolution |
| --- | --- |
| Root-relative URLs in JSX attributes, constants, objects and arrays | `/icons/logo.svg` maps to `public/icons/logo.svg` by default. |
| Static JS/TS imports | Resolve `./` and `../` from the source file. Explicit aliases such as `@/icons/logo.svg` resolve from their configured directory. |
| CSS and SCSS `url()` | Resolve root URLs, configured aliases and stylesheet-relative paths. |

URL lookups ignore queries and fragments and decode percent escapes once per segment. Suggestions preserve URL encoding, queries and fragments. An exact match wins. If there are several case-insensitive matches and no exact match, the report lists every candidate. Missing files are skipped.

`asset-path-case` checks complete literal values where they are declared, including fixture data, parameter and destructuring defaults, literal results of `&&`, `||` and `??`, and runtime TypeScript namespace constants. It skips comments, external URLs, dynamic imports, interpolated or concatenated paths, ambiguous relative JSX URLs and unsafe URL escapes. It does not evaluate project code, load build settings, inspect Tailwind classes or search untouched source files when an asset is renamed.

## import-path-case

An import can work locally and break a build on a case-sensitive host. RuleKite checks each directory and file name in local module references against the Git index. For example, `import Header from './components/header'` in `src/page.tsx` can produce this diagnostic.

```text
RuleKite [error] import-path-case: module paths differ in case and may fail on case-sensitive hosts.
  "src/page.tsx": 1:21 "./components/header" differs from "src/components/Header.tsx" in Git. Use "./components/Header".
```

| Reference from `src/page.tsx` | Matching file in Git | Resolution |
| --- | --- | --- |
| `./components/Header.tsx` | `src/components/Header.tsx` | Explicit file name |
| `./components/Header` | `src/components/Header.tsx` | Omitted extension |
| `./components/card` | `src/components/card/index.tsx` | Directory entry point |
| `./components/card/` | `src/components/card/index.tsx` | Directory entry point only |
| `@/components/Header` | `src/components/Header.tsx` | Configured alias mapping `@` to `src` |
| `./reporter.js` | `src/reporter.ts` | TypeScript extension substitution |

In TypeScript, the rule also looks for TypeScript source and declaration files corresponding to `.js`, `.mjs` and `.cjs` imports. A suggested fix keeps the runtime extension. For example, `./Reporter.js` becomes `./reporter.js` when the source is `reporter.ts`.

The rule scans staged `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts` and `.cts` files, including TypeScript declarations. It checks ordinary, side-effect and type-only imports, named and wildcard re-exports, dynamic `import()`, TypeScript references such as `typeof import('./Header')`, and CommonJS `require()`. A local parameter or binding named `require` is skipped unless it is a recognized Node.js `createRequire` loader. RuleKite recognizes both ESM imports and CommonJS bindings such as `const { createRequire } = require("node:module")`. Paths must be literal strings. Variables, concatenation and template interpolation are skipped.

Relative paths resolve from the importing file. Configure aliases explicitly for other local prefixes. Any exact match passes. If several files match only when ignoring case, the report lists all candidates. Missing modules are skipped. Renaming a module alone does not trigger a search through unchanged files for old references.

## invalid-html-nesting

Invalid HTML can change the DOM during parsing, cause hydration errors or make controls difficult to use. RuleKite checks the structure even in client-only components and conditional branches. It does not need to start the app, execute project code or prove that a user can reach a particular screen.

For example, this trigger creates two buttons.

```tsx
import * as Dialog from '@radix-ui/react-dialog';

function EditButton() {
  return <button type="button">Edit</button>;
}

// Invalid
<Dialog.Trigger><EditButton /></Dialog.Trigger>

// Valid
<Dialog.Trigger asChild><button type="button">Edit</button></Dialog.Trigger>
```

A condition or an empty array does not excuse invalid markup. RuleKite inspects what a `map` or `flatMap` callback returns, even when there are no rows yet. It also tracks simple shared conditions so it can keep mutually exclusive tags apart.

```tsx
// Invalid even when rows is empty
const summary = <p>{rows.map(row => <div key={row.id} />)}</p>;

// Valid because the two anchors are on opposite branches
const Tag = isLink ? 'a' : 'div';
const details = <Tag>{!isLink && <a href="/details">Details</a>}</Tag>;
```

The check covers parent and ancestor constraints, including nested interactive controls, forms and links, block elements in paragraphs, invalid list and table children, and children of void elements. Use one interactive element, move a block outside its paragraph or add the missing table row group. Findings include a line, a column, the relevant elements and a suggested fix.

- RuleKite infers React web usage from staged JavaScript, TypeScript, JSX, package metadata and local JS/TS settings. Shared JSX without a manifest stays eligible. Explicit native-only targets and recognized alternative JSX runtimes are skipped.
- Added, renamed and modified web files must pass in full. RuleKite follows direct and transitive imports, including re-exports, and compares unchanged callers against `HEAD`. Only newly introduced violations in those callers block the commit. For example, if one nested button becomes two at the same call site, the second one is reported. Changes to module resolution can also trigger a check.
- Static analysis follows local components, fragments, explicit and default props, simple branches, assignments, helpers, filtered lists and React element factories, including local re-exports. It recognizes selected Next.js and Radix UI components by import, including common `asChild` and portal patterns. It reads local `paths`, `baseUrl` and workspace package exports independently of the path-case rules.
- Unknown wrappers break the inferred ancestor chain. Dynamic import paths, ambiguous module targets, opaque library internals, complex data flow, unsupported syntax and very deep or recursive trees can hide violations. This check does not validate arbitrary HTML strings, required children or sibling order.
- No cross-run cache or additional project dependencies are needed. RuleKite follows every affected caller. It can avoid re-evaluating unchanged pages when their only dependency on a change is through an unchanged service module that exposes no renderable values. Changes to widely used components can still take longer. The rule accepts `level` and `exclude` with no rule-specific options. Excluded files are omitted from this analysis, including module resolution.

## lowercase-directories

New or renamed directory names cannot contain uppercase letters or spaces. Names such as `user-profile`, `user_profile`, `api-v2` and `2026` all pass. Rename `UserProfile` or `user profile` to `user-profile` and update any references. The rule ignores file names such as `UserProfile.tsx`.

RuleKite checks each parent directory that appears in a staged regular file's path and was absent from `HEAD`. On the first commit, all directories are new. Adding a file to an existing `src/UserProfile/` leaves that directory alone. Adding `src/UserProfile/New Tab/icon.svg` flags only `New Tab`.

Files of any type can introduce a directory. Built-in path exclusions, `files.exclude` and `rules.lowercase-directories.exclude` apply. A file's `@generated` header cannot exempt its directory. There are no rule-specific options.

### Next.js directories

RuleKite uses the same detection for the repository root and nested projects. The project's own root must have a `next.config.js`, `next.config.mjs`, `next.config.ts` or `next.config.mts` file in the Git index, or an indexed `package.json` declaring `next` as a dependency (including dev, peer or optional dependencies). RuleKite never runs the config. An `app/` or `pages/` directory alone does not qualify.

| Router | Directory names that may contain uppercase letters |
| --- | --- |
| App Router (`app/`, `src/app/`) | Dynamic segments such as `[userId]`, `[...filePath]` and `[[...mdxPath]]`, route groups such as `(Account)`, private folders such as `_Internal` and parallel slots such as `@userPanel` |
| Pages Router (`pages/`, `src/pages/`) | Only the three dynamic segment forms above |

In the App Router, RuleKite checks the target after `(.)`, `(..)`, `(..)(..)` or `(...)`. Both `(.)[userId]` and `(.)user-profile` pass. The static target in `(.)UserProfile` still fails.

Each exception applies to one directory name. Spaces always fail, even in `[user Id]`. With `packages/web/next.config.ts` staged, `packages/web/src/app/@photoModal/(.)[photoId]/BadFolder/` reports only `BadFolder`. The marker does not apply to sibling projects.

## Configuration

Use an optional `rulekite.jsonc` at the Git root. Use that exact lowercase name even on case-insensitive file systems. Rename or remove conflicting spellings in Git and in your working tree. The [bundled schema](./schema.json) provides editor completions. Comments and trailing commas are supported. This example warns above 350 lines, adds exclusions, checks PDF references and maps `@` to `src` for both asset and module references.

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
    },
    "asset-path-case": {
      "level": "error",
      "exclude": ["src/demo/"],
      "options": {
        "publicDir": "public",
        "aliases": { "@": "src/", "@assets": "public/assets/" },
        "extensions": ["...", ".pdf"]
      }
    },
    "import-path-case": {
      "options": {
        "aliases": { "@": "src/" }
      }
    },
    "invalid-html-nesting": {
      "level": "error"
    },
    "lowercase-directories": {
      "exclude": ["fixtures/"]
    }
  }
}
```

- `level` defaults to `"error"` (block the commit). Set it to `"warn"` to report and allow the commit or `"off"` to skip the check.
- `options.max` accepts a positive integer. The default is `500`. Files exactly at the limit pass.
- `asset-path-case.options.publicDir` selects one directory relative to the Git root. It defaults to `public`.
- `asset-path-case` and `import-path-case` each have their own `options.aliases` mapping from full prefixes to repository-relative directories. The longest matching prefix wins. These two path rules do not read aliases from `tsconfig.json`, `jsconfig.json` or build settings.
- `asset-path-case.options.extensions` replaces the default list. Use `[".svg"]` for SVG alone, or include `"..."` to keep the defaults. Extensions are selected case-insensitively. Defaults cover images and icons (`png jpg jpeg gif svg webp avif ico bmp`), fonts (`woff woff2 ttf otf eot`), video (`mp4 webm ogv mov`) and audio (`mp3 wav ogg m4a aac flac`).
- `files.exclude` applies to all rules. A rule's own `exclude` adds paths for that rule alone. Both lists extend the built-in exclusions.
- Keep any `hooks.autoInstall` setting created by `init`. This setting controls native hook installation.

For `asset-path-case` and `import-path-case`, a syntax error that prevents parsing blocks the check even at `warn`. To skip parsing a source file, exclude it from each applicable reference check or use `files.exclude` to skip all checks for that file. Exclusions leave the file available as a lookup target in the Git index.

Use repository-relative paths with forward slashes. A trailing slash includes the entire directory. Use `*` within one path segment or `**` across directories. Parentheses and square brackets are literal so Next.js route names work as written. Negated patterns and parent directory references are unsupported.

Stage configuration changes with `git add rulekite.jsonc`. The staged check reads the configuration from the Git index, including a previously committed file that has no new changes. A missing file uses defaults. An invalid file blocks the commit. The `init` and `doctor` commands read values from the working tree and check the filename in both the working tree and the index.

### Migrating from package.json

Version 0.5.0 enables all five checks by default. Version 0.4.0 only checks file length and cannot read `rulekite.jsonc`.

1. If you have a top-level `rulekite` field in `package.json`, move `rulekite.exclude` to `files.exclude` and `rulekite.autoInstall` to `hooks.autoInstall` in `rulekite.jsonc`. Remove the old field and keep your hook installation scripts. RuleKite reports legacy settings without rewriting them.
2. Upgrade the dependency with your package manager, for example `pnpm add -D rulekite@0.5.0`. Run `pnpm exec rulekite doctor` to verify the installation.
3. Stage the updated manifest, lockfile and any new configuration together. Run `pnpm exec rulekite check --staged` before committing.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Checks passed or only emitted warnings, doctor found no remaining issue, or initialization completed, was previewed or was cancelled. |
| 1 | A rule reported a violation at the `error` level, or doctor reported an unresolved setup issue. |
| 2 | Invalid arguments, invalid configuration, source parsing failure, Git error or setup failure. |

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
