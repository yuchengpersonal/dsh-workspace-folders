# DSH Workspace Folders

让 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 像 Codex 的 local project 一样，**一个工作区附加多个文件夹**。

[![tests](https://github.com/yuchengpersonal/dsh-workspace-folders/actions/workflows/test.yml/badge.svg)](https://github.com/yuchengpersonal/dsh-workspace-folders/actions/workflows/test.yml)

一个非官方社区插件：在侧边栏工作区的 `…` / 右键菜单中选择 **管理文件夹**，打开和 Codex “编辑项目”同风格的工作区编辑弹窗。可以把已附加目录 **设为主文件夹**；新 chat（DSH 可能复用的 blank 顶层会话）从 primary 开始，已经开始 turn 的会话与 worktree 不迁移。所有 source folders 由该 workspace 的会话共享，并按每个会话当前目录维护 DSH 可写根。

## 功能

- **工作区级多文件夹**：在 **编辑工作区 → 源文件夹** 中查看主文件夹和所有附加文件夹；
- **Make primary**：在附加文件夹行点 **设为主文件夹**，保存后新 chat（含 DSH 复用的 blank 顶层会话）从新 primary 开始；已开始 turn 的会话不迁移，subagent 不迁移；旧 primary 自动成为附加文件夹；
- **一步多选添加**：点击 **添加文件夹** 打开宿主目录选择器，在一次选择中可以选一个或多个目录（macOS 原生选择器）；每个目录都会校验、规范化后加入草稿；不需要输入绝对路径；
- **添加工作区也能多选**：侧边栏的添加工作区按钮（macOS 原生目录面板）可一次选择多个目录；选一个沿用原流程，选多个会进入“添加工作区”草稿，让你选主文件夹、增删文件夹并一次创建并绑定到同一个 workspace；
- **草稿 + 保存**：添加、移除和 primary 切换都先修改本地草稿，只有点 **保存** 才以一次原子替换写入；
- **沙箱感知**：在 `workspace-write` 下，Host 通过 `sandboxPolicy.registerWritableRoot` 为同项目 live Agent 注册额外可写根；`read-only` 仍只读；
- **模型可见**：下一次模型请求会带上附加目录、完整路径和使用说明；`glob`/`grep` 搜附加目录时需要把该目录的绝对路径作为 `path` 传入；
- **可访问性**：模态对话框的焦点圈定、Escape、ARIA label/description、live region 和错误提示；
- **工作区隔离**：只影响所属 workspace；目录缺失时显示“不可用”，移除不会删除磁盘上的文件；
- **owner-only API**：管理接口复用 DSH 的认证并要求本地 workspace owner。

## 安装

当前在 DSH **0.3.0-rc.4** 上验证；`engines.dsh: ^0.3.0-rc.3` 允许该版本。Node.js 22+ 用于跑测试。

**从 npm 安装（推荐，v0.3.1 起）**：

```sh
dsh plugin --profile web add @yuchengpersonal/dsh-workspace-folders
```

或在 DSH 的 **Plugins → Add plugin** 中搜索包名安装。

**从 GitHub 直接安装（v0.1.1 起）**：在 DSH 的 **Plugins → Add plugin → 安装第三方插件 → Git 仓库** 中输入：

```text
https://github.com/yuchengpersonal/dsh-workspace-folders.git
```

仓库根目录就是 DSH bundle 包（`package.json` 声明了 `dsh.bundle`），所以直接填仓库 URL 即可，无需再指定 `plugin/` 子目录。

**本地克隆安装**：

```sh
git clone https://github.com/yuchengpersonal/dsh-workspace-folders.git
cd dsh-workspace-folders
```

- 打开 **Plugins → Add plugin**，选择克隆下来的仓库根目录（不是其子目录）；
- 或者用 DSH Host 的 `plugin_manager` 工具：`install_bundle` target 指向 `/path/to/dsh-workspace-folders`。

更完整的安装、使用与限制见 [docs/USAGE.md](docs/USAGE.md)。

### 使用

1. 在侧边栏工作区行上点 `…` 或右键，选择 **管理文件夹**；
2. 弹窗列出 **源文件夹**，用 **添加文件夹**（可一次多选）/ `×` 修改本地草稿；点附加行的 **设为主文件夹** 可切换 primary，最后点 **保存**；
3. 关闭或取消会丢弃未保存的草稿；当前 primary 不能直接移除，切换后旧 primary 会留在附加列表中；primary 只作用于尚未开始 turn 的 blank 顶层会话（DSH“新会话”会复用这种 blank）。

### 一次多选文件夹新建工作区

- 点侧边栏“工作区”标题旁的 **添加工作区**：macOS 原生目录面板支持一次多选目录（`allowsMultipleSelection = true`）。
- 只选一个目录：沿用 DSH 原行为，立即创建/打开该 workspace。
- 选择多个目录：进入 **添加工作区** 草稿弹窗，第一个目录先作为 primary；你可以点 **设为主文件夹**、**添加文件夹**（再次多选）或 `×` 调整，最后点 **创建**。其余目录成为这个 workspace 的附加 source folders。
- 若主文件夹已是一个现有 workspace，会显示明确错误，避免意外覆盖原 workspace 的文件夹设置；更换主文件夹再创建，或从侧边栏直接打开已有 workspace。
- 多选依赖 DSH 原生目录选择器 + macOS 宿主面板；browse 后端保持 DSH 原流程，其他原生平台回退到原来的单选选择器（包括“编辑工作区”的添加文件夹）。

## 设计边界

| 能力 | 当前实现 |
|---|---|
| 多个附加文件夹、工作区级共享、worktree 继承 | 支持 |
| 添加工作区时一次多选目录 | macOS 原生目录面板支持；打开“添加工作区”草稿并可设置 primary |
| 主目录 | 可在已附加源中切换 **Make primary**；新 chat 从 primary 开始，已有内容的会话/worktree 不迁移 |
| 文件读写与 Bash | 新增可写根遵循同一个 sandbox policy |
| `glob` / `grep` | 默认不合并多根；传附加目录的绝对 `path` |
| 文件树 / Diff review | 仍是单根视图，不额外展示附加目录 |
| 外部目录配置 | 按 workspace 保存在 DSH storage domain，不写进项目目录 |

与 Codex 的逐项对照以及边界见 [设计文档](docs/03-design.md)。

## 调研与文档

| 内容 | 文件 |
|---|---|
| Codex 多文件夹能力调研（官方文档与 CLI 证据） | [docs/01-codex-research.md](docs/01-codex-research.md) |
| DSH 扩展点、安全边界与限制 | [docs/02-dsh-analysis.md](docs/02-dsh-analysis.md) |
| 设计、数据模型、HTTP API 与交互 | [docs/03-design.md](docs/03-design.md) |
| 自动化测试、真实验证记录与已知限制 | [docs/04-verification.md](docs/04-verification.md) |
| 插件使用说明 | [docs/USAGE.md](docs/USAGE.md) |
| 贡献指南 | [CONTRIBUTING.md](CONTRIBUTING.md) |

## 开发

```sh
node --test tests/*.test.mjs
```

测试使用 Node 内置的 `node:test`，没有额外的运行时依赖。CI 在每次 push / PR 上运行同一套测试。

## English overview

Workspace Folders is an unofficial community plugin for DeepSeek Harness 0.3.0-rc.4. It adds a workspace-level folder manager: open the workspace's context menu, choose **Manage folders**, and edit **Source folders** in a Codex-style modal. **Add folder** opens the native directory chooser directly. Changes are kept as a local draft and committed atomically on **Save**. Any attached folder can be **Make primary**; new top-level sessions start there, while existing sessions and worktrees keep their current directory. All source folders are shared by the workspace and become writable under `workspace-write` through `sandboxPolicy.registerWritableRoot` (read-only stays read-only). The native **Add workspace** flow also supports selecting multiple folders at once; a multi-folder selection opens an “Add workspace” draft before creating. Read the Chinese documentation above for design details and limitations.

## License

[MIT](LICENSE)
