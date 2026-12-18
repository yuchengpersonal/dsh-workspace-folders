# DSH Workspace Folders

**English** | [简体中文](README.zh-CN.md)

Attach **multiple folders to one [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) workspace**, the way Codex local projects work.

[![tests](https://github.com/yuchengpersonal/dsh-workspace-folders/actions/workflows/test.yml/badge.svg)](https://github.com/yuchengpersonal/dsh-workspace-folders/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/@yuchengpersonal/dsh-workspace-folders)](https://www.npmjs.com/package/@yuchengpersonal/dsh-workspace-folders)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

An unofficial community plugin: choose **Manage folders** from a workspace's `…` / right-click menu in the sidebar to open a Codex-style "Edit project" modal. Any attached folder can be made the **primary** folder; new chats (including blank top-level sessions DSH may reuse) start from the primary, while sessions that have already started a turn and worktrees are not migrated. All source folders are shared by the workspace's sessions, and DSH writable roots are maintained per session directory.

## Features

- **Workspace-level multi-folder**: view the primary folder and all attached folders under **Edit workspace → Source folders**.
- **Make primary**: click **Make primary** on an attached folder row; after saving, new chats (including reused blank top-level sessions) start from the new primary. Sessions that have started a turn are not migrated, subagents are not migrated, and the old primary automatically becomes an attached folder.
- **Multi-select add in one step**: **Add folder** opens the host directory picker where you can select one or more directories at once (macOS native picker). Each directory is validated and normalized into the draft — no absolute paths to type.
- **Multi-select when adding a workspace**: the sidebar **Add workspace** button (macOS native directory panel) also supports selecting multiple directories at once. One directory keeps the original flow; multiple directories open an "Add workspace" draft where you pick the primary, add/remove folders, and create and bind them to a single workspace in one go.
- **Draft + save**: adding, removing, and switching primary only edit a local draft; **Save** writes everything as one atomic replacement.
- **Sandbox-aware**: under `workspace-write`, the host registers extra writable roots for live agents in the same project via `sandboxPolicy.registerWritableRoot`; `read-only` stays read-only.
- **Model-visible**: the next model request includes the attached directories, their full paths, and usage notes. To search an attached directory with `glob`/`grep`, pass its absolute path as `path`.
- **Accessibility**: focus trapping, Escape, ARIA labels/descriptions, live regions, and error announcements in the modal.
- **Workspace isolation**: only affects the owning workspace. Missing directories show as "unavailable"; removing a folder never deletes files on disk.
- **Owner-only API**: management endpoints reuse DSH authentication and require the local workspace owner.

## Installation

Verified on DSH **0.3.0-rc.4**; `engines.dsh: ^0.3.0-rc.3` allows that version. Node.js 22+ is used for tests.

**From npm (recommended, since v0.3.1)**:

```sh
dsh plugin --profile web add @yuchengpersonal/dsh-workspace-folders
```

Or search for the package name under **Plugins → Add plugin** in DSH.

**From GitHub (since v0.1.1)**: in DSH, go to **Plugins → Add plugin → Install third-party plugin → Git repository** and enter:

```text
https://github.com/yuchengpersonal/dsh-workspace-folders.git
```

The repository root is the DSH bundle package (`package.json` declares `dsh.bundle`), so the repository URL is enough — no `plugin/` subdirectory needed.

**From a local clone**:

```sh
git clone https://github.com/yuchengpersonal/dsh-workspace-folders.git
cd dsh-workspace-folders
```

- Open **Plugins → Add plugin** and select the cloned repository root (not a subdirectory); or
- Use the DSH host's `plugin_manager` tool with `install_bundle` targeting `/path/to/dsh-workspace-folders`.

See [docs/USAGE.md](docs/USAGE.md) for fuller installation, usage, and limitations.

## Usage

1. Click `…` or right-click a workspace row in the sidebar and choose **Manage folders**.
2. The modal lists **Source folders**. Use **Add folder** (multi-select supported) / `×` to edit the local draft; click **Make primary** on an attached row to switch primary; finally click **Save**.
3. Closing or cancelling discards the unsaved draft. The current primary cannot be removed directly — after switching, the old primary stays in the attached list. Primary only applies to blank top-level sessions that have not started a turn (DSH "new session" reuses such blanks).

### Create a workspace from multiple folders at once

- Click **Add workspace** next to the sidebar "Workspaces" heading: the macOS native directory panel supports multi-select (`allowsMultipleSelection = true`).
- One directory selected: original DSH behavior, the workspace is created/opened immediately.
- Multiple directories selected: an **Add workspace** draft modal opens with the first directory as primary. Use **Make primary**, **Add folder** (multi-select again), or `×` to adjust, then click **Create**. The remaining directories become attached source folders of this workspace.
- If the primary folder is already an existing workspace, a clear error is shown to avoid overwriting that workspace's folder settings; pick a different primary or open the existing workspace from the sidebar.
- Multi-select relies on the DSH native directory picker plus the macOS host panel. The browse backend keeps the original DSH flow, and other native platforms fall back to the original single-select picker (including **Add folder** in "Edit workspace").

## Design boundaries

| Capability | Current implementation |
|---|---|
| Multiple attached folders, workspace-level sharing, worktree inheritance | Supported |
| Multi-select directories when adding a workspace | Supported on the macOS native directory panel; opens an "Add workspace" draft with primary selection |
| Primary directory | Switchable via **Make primary** among attached sources; new chats start from primary, existing sessions/worktrees are not migrated |
| File read/write and Bash | Extra writable roots follow the same sandbox policy |
| `glob` / `grep` | Roots are not merged by default; pass the attached directory's absolute `path` |
| File tree / diff review | Still single-root views; attached directories are not shown separately |
| External directory config | Stored per workspace in the DSH storage domain, not written into project directories |

See the [design document](docs/03-design.md) for a point-by-point comparison with Codex and the boundaries (in Chinese).

## Research and documentation

| Content | File |
|---|---|
| Codex multi-folder research (official docs and CLI evidence) | [docs/01-codex-research.md](docs/01-codex-research.md) |
| DSH extension points, security boundaries, limitations | [docs/02-dsh-analysis.md](docs/02-dsh-analysis.md) |
| Design, data model, HTTP API, interaction | [docs/03-design.md](docs/03-design.md) |
| Automated tests, real verification records, known limitations | [docs/04-verification.md](docs/04-verification.md) |
| Plugin usage guide | [docs/USAGE.md](docs/USAGE.md) |
| Contributing guide | [CONTRIBUTING.md](CONTRIBUTING.md) |

## Development

```sh
node --test tests/*.test.mjs
```

Tests use Node's built-in `node:test` with no extra runtime dependencies. CI runs the same suite on every push / PR.

## License

[MIT](LICENSE)
