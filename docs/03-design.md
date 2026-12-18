# 多文件夹工作区插件设计

## 1. 目标与边界

### 目标

在 DSH 现有 workspace 概念之上，补上 Codex 式“一个工作区附加多个文件夹”的用户能力：

- 一个 workspace 持久保存多个附加文件夹；
- 支持把已附加的源文件夹设为 workspace 级 primary；新 chat（尚未开始 turn 的 blank 顶层会话）默认从 primary 开始；
- 所有属于该 workspace 的会话自动继承；新会话、恢复、fork 后仍生效；
- 模型和实际工具调用都能访问附加文件夹；
- 与 `workspace-write` 沙箱协调：扩展可写根而不解除沙箱；`read-only` 仍只读；
- 在侧边栏工作区的 `…` / 右键菜单中打开 **编辑工作区** 弹窗，查看源文件夹（主文件夹 + 附加文件夹），在草稿中新增、移除并保存；
- 在 DSH 的 **添加工作区** 入口支持一次多选多个文件夹，并可在创建前用同一草稿切换 primary、增删目录；
- 用户操作与权限授予都只允许本地 Host owner。

### 非目标（v1 明确不做）

- 不改变 DSH 的 Workspace 分组、排序、归档、重命名逻辑；
- 不通过修改 DSH Workspace 的 `path` 来实现 Make primary；也不自动迁移已开始 turn 的已有会话或 worktree 的当前目录；
- 不改 DSH 的 `AGENTS.md`、skills、Git 发现实现（新会话只是从 primary cwd 开始）；
- 不将所有附加目录合并进默认的 `glob`/`grep` 根；
- 不修改右侧文件树、变更 diff/review 的主目录视图；
- 不提供对远程 execution host 的额外根（当前插件只注册本地会话的根）；
- 不支持在同一个 workspace 内给不同 chat 配置不同目录集（按项目共享）。

“Make primary” 是插件层的 workspace 默认目录覆盖，不修改 DSH Workspace 的 `path`；实现与边界见 3.3 节。

## 2. 总体架构

```text
┌──────────────────────── Web Client (client.js) ────────────────────────┐
│ ctx.contextMenus: workspace 菜单 “管理文件夹”（order 150）              │
│ shell.overlay: “编辑工作区”弹窗（源文件夹列表 + 草稿编辑）              │
│ pickFolders() / pickDirectory()  /  GET(workspaceId) · preview · replace │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ POST /api/workspace-folders
                                │ auth required + owner-only
┌───────────────────────────────▼─────────────────────────────────────────┐
│ Host plugin (index.js)                                                   │
│  ├─ storageDomain domain: workspace_folders / table: folders             │
│  ├─ workspaceId / sessionId 解析器：project key + primary               │
│  ├─ preview / replace 草稿校验与原子写入；保留 add/remove 兼容 API        │
│  ├─ agent/created / agent/disposed 生命周期投影                          │
│  ├─ sandboxPolicy.registerWritableRoot(session, folder)                  │
│  └─ systemPrompt.context("workspace-folders:current")                    │
└──────────────┬───────────────────────────────┬────────────────────────────┘
               │                               │
    ┌──────────▼──────────┐           ┌────────▼─────────────┐
    │ DSH Filesystem/Bash │           │ Runtime prompt       │
    │ sandbox policy      │           │ list + usage note    │
    └─────────────────────┘           └──────────────────────┘
```

## 3. 数据模型

### 3.1 Project identity

管理 UI 直接按 `workspaceId` 定位项目。下面的 Session → 项目解析用于兼容的 `sessionId` API、以及把运行时权限归属到 workspace：

1. 在 `ctx.workspaceRegistry.list()` 中按 `workspace.sessionIds.includes(sessionId)` 找到 Workspace；
2. 对 live Agent，取其 Session header 的 `cwd` canonical 后匹配 `workspace.path`（用于刚创建、尚未被 registry 计入的空白会话）；
3. 若仍无 Workspace，使用 `workspaceFiles.scopeOf(sessionId).workspaceRoot` 或 live session cwd 作为无 Workspace 的 fallback。

有 Workspace 时：

```text
key           = "workspace:<workspaceId>"
workspacePath = workspace.path (canonical)
primary       = record.primary ?? workspacePath
```

无 Workspace 时：

```text
key           = "directory:<canonical header cwd 或当前 cwd>"
workspacePath = 该 canonical directory
primary       = record.primary ?? workspacePath
```

这样配置是项目级而不是聊天级。Session 进入 worktree 后，Workspace membership（基于 header 原始项目）仍定位到同一个项目；workspace 被删除后记录保留在存储中，不会因重命名/移动 registry 而破坏。

### 3.2 Durable record

Storage domain（unit version 2，`compatibleVersions: [1]`）：

```json
{
  "domain": "workspace_folders",
  "version": 2,
  "compatibleVersions": [1],
  "tables": { "folders": {} }
}
```

key 是上面的 project key；value：

```json
{
  "version": 2,
  "paths": ["/canonical/abs/folder-a", "/canonical/abs/folder-b"],
  "primary": "/canonical/abs/default-folder"
}
```

- `paths` 只保存 canonical 绝对路径（不包含当前 primary）；`primary` 只在 primary ≠ `workspacePath` 时存在；
- v1 的 `{ version: 1, paths }` 仍可读取：解析为当前 shape 且没有 primary 覆盖值；下一次写入可升级为 v2；
- 数组顺序即添加顺序，UI 按此显示；
- 当 `paths` 为空且没有 primary 覆盖值时删除整条记录；保留可用 primary 时不删除空 paths 的记录；
- 打开 domain 时用严格 `parse()` 验证版本、数组、字符串、绝对路径以及 primary 不与附加路径重复；防损坏数据静默进入权限逻辑；
- 写入使用 domain 的 durable `put`/`delete`；项目锁串行化整个 replace，session 锁串行化 grant 的差量同步，避免并发 add/remove/reload 交错。

选择 storage 而非 Workspace 表或 session log 的原因：不触碰 Workspace 的迁移与消费者，不把用户级授权写进可被仓库影响的文件，也不要求恢复/重放来自定义事件。

### 3.3 Primary 与附加目录

- 一个 workspace 的源集合是 `[primary, ...paths]`，每项都是 canonical 绝对路径；primary 默认是 `workspacePath`（DSH Workspace path），可在已附加源中切换；
- 切换 primary 是 Workspace 级草稿操作：旧 primary 成为附加目录，新 primary 从附加目录移除；一次 `replace` 同时写入 primary 和 paths，失败不改变任何一方；
- **不改 `workspace.path`**，也不改历史 Session 的 header/project membership。primary 只影响尚未开始任何 turn 的顶层 blank 会话的当前目录；
- 应用规则使用 DSH 自己的 **blank** 定义与 New chat reuse 语义：顶层（`origin` 为空、`delegationDepth` 0）、尚未开始任何 turn（`turnBoundaryOf`: `lastTurn === 0`、`openTurnStartSeq === null`），且当前 cwd 是 `workspacePath` 或已附加 source 时，才通过 `ctx.workingDirectory.set(agent, primary)` 对齐 primary。因此新建、`source = 'resume'` 复用的 blank、以及 primary 保存后已存在的 live blank 都会跟随；任何已开始 turn 的会话（包括有历史的 resume/fork）以及 worktree 的 cwd 都不迁移，subagent/side/rewind 也不跟随。DSH Forge 可以在首个 turn 前进入 worktree（此时仍是 blank）；该 cwd 不在 workspacePath/source 集合中，所以同样不会被拉回 primary；
- `workspace-root/change` 后重算授权：所有 source folders 对同 workspace 的会话共享，每个会话的额外可写根 = 源集合中不等于该会话当前 cwd 的目录。因此已有会话仍能访问新 primary，worktree 会话也仍能访问原 workspace 根；
- 已知边界：正常 UI 切换 primary 会把旧 primary 留在 sources，旧 primary 上的 blank 会继续跟随；若 API 调用者手动把旧 primary 从 paths 删除，那个旧目录就不再在 allowed 集合中，其上的 blank 不会继续被迁移。若用户显式把某个 worktree 路径添加为 source，该 worktree 上的 blank 也可能跟随 primary（路径已成为 source 的结果）。
- 附加目录不能等于 primary；重复添加会被拒绝；附加目录中的文件系统根 `/`（或盘符根）会被拒绝，避免一次误操作等于全局放开；
- `primary` 改变时必须指向已存在目录；`replace` 时 primary 不能同时出现在附加 paths；UI 只能在当前已附加且可用的目录中选择 primary；
- 目录选择器返回绝对路径；Host API 仍接受相对路径（按当前 primary 解析）和 `~/` 展开，供兼容 API/测试调用；新管理 UI 不再提供路径输入框；
- 嵌套目录不强制拒绝（可能与父目录同属合法工作集合）；去重基于 canonical 路径。用户应清楚：添加父目录会让整个子树获得该权限。

## 4. 权限与模型上下文

### 4.1 运行时授权

对每个属于该 project 的 live Agent：

```text
ctx.sandboxPolicy.registerWritableRoot(agent.session, folderPath)
```

Host 维护 `sessionId → (folderPath → disposer)`、`sessionId → project` 的派生缓存：

- 可写根集合来自 `[primary, ...paths]`，减去该会话当前的 `workingDirectory`：当前 cwd 已经是隐式根；其他每个 source folder 都要注册；
- 插件初次激活：扫描 `ctx.agents.list()`，为现有 Agent 与集合差量同步；
- `agent/created`：计算 project；对 blank 顶层会话按 3.3 的规则应用 primary，然后同步可写根；
- `session/event` 的 `workspace-root/change`（worktree enter/exit、恢复等）：按新的 current cwd 重算差量；
- `agent/disposed`：释放该 Agent 的注册与映射；
- 添加/移除/修改 primary：持久化成功后同步所有 live Agents；
- 重启后：Agent 创建时重新注册，因为 DSH 的 grant 本身不随日志持久化；
- 已运行的进程保留旧根集合，之后的工具调用读取新集合（DSH 语义，需在 UI/文档说明）。
- 每个 Session 的初始化/授权同步与每个 project 的写操作分别串行，防止并发 `agent/created`、`workspace-root/change` 与 `replace` 重复注册同一个根。

安全属性：

- 只注册真实存在且为目录的 canonical 路径；路径不存在或变成符号链接时跳过（运行时 sandbox 还会再校验）；
- `registerWritableRoot` 只扩展 `workspace-write`。`read-only` 下写入仍被拒；不调用 approval 绕过、不改 sandbox 模式；
- 没有新写 Session 事件、没有自定义工具绕过 `ctx.fs`/`ctx.sandboxPolicy`。

### 4.2 文件工具与 Bash

- `write`/`edit`/`apply_patch` 等 mutation 通过 `fs-sandbox` 的 policy 解析，读到新增根后允许写附加目录；
- Bash 使用同一 `sandboxPolicy` 解析出的 writable roots；
- `read`/`read_image` 读取本来不受根限制，用绝对路径可读附加目录；
- `glob`/`grep` 不传 `path` 时仍只看当前 cwd。上下文会明确指示：搜索附加目录时把该目录的绝对路径作为 `path` 传入；
- 相对路径仍从 primary/当前 cwd 解析，绝不把 workspace 改成多 cwd。

### 4.3 Prompt context

注册 `ctx.systemPrompt.context`：

```text
name: "workspace-folders:current"
order: getContextOrder("SANDBOX_POLICY") - 1
required: true
interpolate: false
```

在当前会话有附加文件夹，或 primary 被覆盖（≠ `workspacePath`）时返回文本，例如：

```text
Workspace source folders shared by this project:
- "/path/frontend" (default for new sessions)
- "/path/backend"

The current session working directory is "/path/frontend". Relative paths
resolve from it; use absolute paths to read, edit, search, or run commands
in the other source folders. The glob and grep tools search only the current
working directory unless path is supplied; pass another source folder's
absolute path as path to search it. Writes remain subject to the current file
policy; read-only mode stays read-only.
```

动态上下文在下一次模型请求时刷新，不落额外事件。

## 5. HTTP API

路由：`exact /api/workspace-folders`，`auth: 'required'`，所有方法均要求 `peer.principal.kind === 'owner'`。

### `GET /api/workspace-folders?workspaceId=<WorkspaceId>`

新 UI 使用 `workspaceId`；为兼容早期实现，`?sessionId=<SessionId>` 仍被接受。

成功返回：

```json
{
  "ok": true,
  "state": {
    "projectKey": "workspace:...",
    "workspaceId": "...",
    "workspaceTitle": "...",
    "workspacePath": "/abs/workspace-path",
    "primary": "/abs/primary-or-workspace-path",
    "primaryAvailable": true,
    "workingDirectory": "/abs/primary-or-worktree",
    "folders": [
      { "path": "/abs/extra", "name": "extra", "available": true }
    ],
    "canManage": true,
    "activeGrants": ["/abs/extra"]
  }
}
```

- `available` / `primaryAvailable` 由 `lstat().isDirectory()` 计算；目录丢失或变成符号链接时为 false，UI 会标记但保留条目供用户移除；
- `workspacePath` 是 DSH Workspace 的原始 path；`primary` 是插件选出的默认目录（未覆盖时等于 workspacePath）；
- `activeGrants` 是派生运行时集合（不持久化）：`workspaceId` 模式下为该项目 live 会话已注册根的并集；`sessionId` 模式下为当前 Agent 已注册的集合；集合表示“源目录 − 该会话 current cwd”；
- `workingDirectory` 与 `primary` 分开：`sessionId` 模式正确表示进入 worktree 的会话或切换 primary 前的旧会话，`workspaceId` 模式为默认 primary；
- 未知 workspace 返回 `workspace_not_found`，未知 session 返回 `session_not_found`。

### `POST /api/workspace-folders`

所有 POST 请求用 `workspaceId`（或兼容的 `sessionId`）定位项目。**编辑器用 `preview` + `replace`，不会在每次点击时直接落盘**。

```json
{ "action": "preview", "workspaceId": "...", "path": "../backend", "primary": "/canonical/abs/draft-primary" }
```

`preview` 验证目录存在、不是 primary、不是文件系统根，返回规范化结果但不写存储、不注册可写根，也不检查前端草稿里是否已有该目录。`primary` 是可选的草稿 primary（未提供时用已保存 primary），让用户在未保存的主文件夹切换后仍能正确校验新的添加。

```json
{ "ok": true, "folder": { "path": "/canonical/abs/backend", "name": "backend", "available": true } }
```

```json
{
  "action": "replace",
  "workspaceId": "...",
  "primary": "/canonical/abs/a",
  "paths": ["/canonical/abs/old-primary", "/canonical/b"]
}
```

`replace` 原子提交整份源集合草稿：`paths` 最多 256 个附加路径，`primary` 是可选的新主目录（未提供时保持当前 primary，兼容旧客户端）；所有目录逐个重新解析/规范化，拒绝重复、primary 也在 paths、根目录、缺失目录；任一失败则完全不改已存记录，也不改运行时授权。全部通过后用一次 durable 写入保存整份记录，再同步 live Agents 的根。`primary === workspacePath` 时省略 `primary` 字段；`paths` 为空且没有覆盖 primary 时删除记录。下一次模型请求上下文随之更新。

早期会话级 API 仍保留：

```json
{ "action": "add", "sessionId": "...", "path": "/abs/existing-folder" }
```

```json
{ "action": "remove", "sessionId": "...", "path": "/abs/extra" }
```

所有成功的 mutation 返回 `{ "ok": true, "state": ... }`，失败统一为：

```json
{ "ok": false, "error": { "code": "folder_duplicate", "message": "..." } }
```

主要错误码：`bad_request`、`folder_not_found`、`not_a_directory`、`folder_duplicate`、`folder_is_primary`、`folder_is_root`、`folder_not_listed`、`session_not_found`、`workspace_not_found`、`workspace_exists`、`picker_busy`、`picker_unsupported`、`picker_failed`、`forbidden`、`internal_error`。

行为：

- 只读 GET 不会写存储；
- `replace` / `add` / `remove` 在同一 project 的串行 mutation 链里执行；先验证/规范化，再持久化，再同步 live Agents；
- 仅 owner 可以读或写，避免对非本地协作者暴露本机路径或授予写权限；
- 路由 handler 本身由 DSH Connection 的来源检查与认证包围；返回 JSON 带 `Cache-Control: no-store`。

### `POST /api/workspace-folders/pick-folders`

owner-only、`auth: 'required'`。用于“添加工作区”的多选目录面板；请求 body 可选 `{ "title": "选择工作区文件夹" }`。成功返回：

```json
{ "ok": true, "folders": [{ "path": "/canonical/abs/a", "name": "a", "available": true }] }
```

取消返回 `folders: []`。macOS 通过原生 `NSOpenPanel`（`allowsMultipleSelection = true`）实现；重复路径会 canonical 去重。`picker_busy` 防止并发的多选面板，`picker_unsupported` 让 Client 回退到 DSH 原来的单选目录流程。该端点不写 storage、不创建 workspace，不授权；创建为 workspace 仍由 DSH 的 `workspaceController` 完成。

## 6. 界面设计（Codex 式工作区编辑）

原先放在会话 composer 上方的文件夹条已移除。现在管理入口与 Codex 的 “编辑项目” 对齐，是 **工作区级** 的：

- Client 通过 `ctx.contextMenus.register({ id: 'workspace.folders', target: 'workspace', order: 150, ... })` 在侧边栏工作区的右键 / `…` 菜单中加入 **管理文件夹**。它与 DSH 自带的重命名（100）、归档所有会话（250）、删除工作区（300）并列，同时注册 `contextMenu.icon` 的 `workspace.folders` 文件夹图标。
- 菜单回调只打开本插件的 overlay store；注册在 `shell.overlay` 上的弹窗据此显示。**不再占用 `conversation.input.dock`，也不再在输入框上方绘制任何 UI**。
- 弹窗仿照 DSH Modal primitive 的结构与行为（不 import `dsh-client-ui-primitives`，复制结构并改用本地 `wsf-` 类名）：全视口遮罩 + 居中 560px 卡片，`role="dialog"`、`aria-modal="true"`、`aria-labelledby`、初始焦点、Tab/Shift+Tab 焦点圈定、Escape 关闭、关闭后恢复调用前焦点。视觉使用 DSH 的 modal 几何、menu/elevation/radius/focus token，不引入硬编码颜色。
- 标题 **编辑工作区**，副标题显示 workspace 名称。内容为 **源文件夹** 列表：
  - 主文件夹行：文件夹图标、名称、**主文件夹** 徽标、完整路径；当前 primary 不能直接移除。primary 不可用时显示 **不可用** 徽标。
  - 每个附加文件夹行：文件夹图标、名称、完整路径、**设为主文件夹** 按钮、28×28 移除按钮。设为主文件夹在目录不可用时禁用，aria-label 包含文件夹名称；移除按钮的 aria-label 含名称和完整路径；目录消失/变符号链接时显示 **不可用** 徽标（正常可读 label token）与提示文字，但仍可移除。
  - primary 的语义：只影响尚未开始 turn 的 blank 顶层会话（DSH New chat 会复用这种 blank）；已开始 turn 的会话与 worktree 的 cwd 不迁移。界面不额外展示提示文字（后续按要求移除了原来的“新会话从主文件夹开始。”提示）。
  - 点击附加行的 **设为主文件夹** 只修改本地草稿：把该目录移到 primary 位置，旧 primary 变成附加行（保持其可用状态）；点保存才提交。每次 primary 切换更新 live region 状态并聚焦“添加文件夹”按钮。
  - 列表底部 **添加文件夹** 行是直接动作，不再展开表单、**没有路径输入框、没有“选择文件夹…”二级按钮、也没有“添加到列表”**。点击后通过 Host 多选目录端点（native 后端；否则回退现有 `pickDirectory()`）打开选择器；一次可选中一个或多个目录。对每个目录 Client 依次发送 `POST { action: 'preview', workspaceId, path, primary: draftPrimary }` 校验并规范化，全部成功后一起加入 **本地草稿**（重复/无效则本次不添加并显示错误），回到“添加文件夹”按钮，等待用户继续操作或点保存。用户取消选择器则不改动任何东西。
  - 选择器打开/校验期间 `busy` 为真，弹窗控件统一禁用，按钮文案与 live region 显示“正在添加文件夹…”；校验失败（例如目录已存在、是 primary、是根）用 `role="alert"` 显示在列表下方，焦点回到“添加文件夹”，不会写入磁盘或授予权限。全部错误用同一套错误码/词典。
  - 页脚只保留一行简短说明 `由此工作区的所有会话共享。`（较长的主目录/文件策略说明留在文档里，不再占弹窗空间），以及 **取消** 和 **保存**。有未保存改动时保存才可用；保存中禁用所有控件并显示“正在保存…”。新增/移除/primary 切换只在草稿中变化，点击 **保存** 才发送 `replace`；关闭或取消会丢弃草稿。保存成功后关闭弹窗并通过 `contextMenus.notify` 显示“工作区文件夹已保存。”。
  - Esc、右上角 X 或遮罩点击关闭弹窗（目录选择器/校验/保存进行中时不关闭）；关闭后焦点恢复到调用它的控件。成功、检查进度与错误都通过 live region 播报。
- 所有文案通过 Client locale 注册（en/zh）；样式只用 DSH 主题 token（`--dsw-*`、`--dsh-frame-*` 及 DSH 已透出的字体/间距变量），未使用宿主私有样式类或组件包。弹窗在 1512px 桌面窗口的浅色/深色主题真实界面验证；更窄宽度与真实读屏器仍未单独验证。

新弹窗每次打开用 `GET /api/workspace-folders?workspaceId=...` 读取一次最新状态；不做长连接订阅。更改的范围是 workspace，而不是当前会话。

### 6.1 “添加工作区”一次多选多个文件夹

- DSH `ui-workspace` 的三个目录流 hole（`sidebar.workspaces.directoryFlow`、`workspace.picker.directoryFlow`、`conversation.hero.workspace.directoryFlow`）平时由官方单选目录选择器占用。当页面广告 `__DSH_DIRECTORY_PICKER_BACKEND__.kind === 'native'` 时，插件以 `priority: -100` 在三个 hole 上注册 `WorkspaceDirectoryFlow`，覆盖 shipped 的单选流；注册受 `remoteAccess.whenAccess('directoryPicker/pick', …)` 门控，因此没有该权限的 Peer 看不到添加工作区入口。
- 流程打开时调用新的 Host 端点 `POST /api/workspace-folders/pick-folders`。macOS 的 Host 通过 `osascript` 运行一个 `NSOpenPanel`，设置 `allowsMultipleSelection = true`（且 `canChooseDirectories = true`、`canChooseFiles = false`）。目录选择器仍由 Host 原生面板提供，插件不实现假的文件浏览器。
- 返回 0 个路径 = 取消；1 个路径 = 直接调用原 owner 的 `onPicked(path)`，保持 DSH 既有行为；多个路径 = 用第一个作为草稿 primary，其余作为附加目录，在已有 **编辑工作区** Modal 的基础上打开 `mode: 'create'` 的 **添加工作区** 草稿。同一个多选端点也用于 **编辑工作区 → 添加文件夹**：选中多个时逐个 `preview`，然后批量追加到当前草稿。
- 创建草稿允许用 **设为主文件夹** 改 primary、用 **添加文件夹** 再次多选目录、用 `×` 移除。点 **创建** 时：Client 先直接调用 DSH Remote 的 `ctx.remote.workspace.create({ path: draftPrimary })`，使用返回值的权威 `created` 标志判断是否本次新建；只有 `created === true` 才继续调用 `POST /api/workspace-folders` 的 `replace`，把 `workspaceId`、最终 primary 与附加 paths 一次写入；最后复用原 owner 的 `onPicked(draftPrimary)` 让 DSH 正常打开该 workspace。`workspacePath` 不改写。
- 若 create 返回 `created: false`，说明 `draftPrimary` 已属于现有 workspace；Client 返回 `workspace_exists` 并提示用户换主文件夹或直接打开已有工作区，**不写任何 folder record**。这不再依赖可能过期的客户端 Workspaces 列表，避免 stale snapshot 覆盖现有文件夹配置。
- `create` 成功但 `replace` 返回明确的 Host 拒绝（例如 `folder_not_found`、`folder_is_root`、`folder_duplicate` 等，均发生在 storage 写入前）时，Client 会用 `workspaces.delete` 回滚本次新建的 workspace。清理成功则清空草稿里的临时 id；清理失败则保留同一 workspaceId 供重试复用，不会创建第二个。对于 `network`/`unknown`/`internal_error` 这类写入结果不确定的失败，**不**做删除（写入可能已成功），保留 id 并用相同幂等 `replace` 重试。若用户在失败后换了 primary，保存前会先清理旧的临时 workspace，清理失败则停止。
- 非 macOS 的 native 后端：Host 端点返回 `picker_unsupported`，Client 回退 `ctx.uiWorkspace.pickDirectory()` 的原生单选流程，功能不丢失；browse 后端不注册该 override，继续使用 DSH 原来的浏览式目录流程。
- 新端点为 owner-only、`auth: 'required'`；`picker_busy` 防止两个多选面板同时打开。它的 `title` 只用于原生面板 message，是普通 argv，不执行命令。
- 该流程不多建新的 UI 容器：创建草稿复用同一个 `shell.overlay` 弹窗、同样主题 token、同样的 ARIA 与焦点行为；新增文案在 en/zh 字典里。

## 7. 关键流程

### 打开与编辑草稿

1. 用户在侧边栏的工作区行上右键 / 点 `…`，菜单中出现 **管理文件夹**；选择后菜单回调把 `{ workspaceId, displayTitle, path }` 放进组件本地 store。
2. 根级 `shell.overlay` 弹窗调用 `GET /api/workspace-folders?workspaceId=...`，填充主文件夹、草稿 primary 和附加文件夹列表。
3. 用户点 **添加文件夹**：macOS native 通过多选端点打开目录选择器并一次选中一个或多个目录（否则回退原 `pickDirectory()`）；Client 对每个路径发送 `POST { action: 'preview', workspaceId, path, primary: draftPrimary }`（没有中间输入框）；Host 规范化并校验目录，返回 `folder`；Client 检查草稿重复后仅把整批追加到本地草稿，状态行提示仍需保存，焦点回到“添加文件夹”按钮。
4. 此选择器同样适用于现有工作区的编辑弹窗；用户点附加文件夹的 **设为主文件夹**：只交换本地草稿中的 primary/附加位置；旧 primary 变为附加行，状态行提示仍需保存。点 × 也只是从草稿移除。
5. 用户点 **保存**：Client 把当前草稿的 primary 和 canonical path 数组作为 `{ action: 'replace', workspaceId, primary, paths }` 发给 Host。Host 在同一 project 的串行链中重新验证整组路径和 primary，做一次 durable 记录写入，再调用 `syncProject` 为项目内所有 live Agent 差异注册/撤销 `sandboxPolicy.registerWritableRoot`。任一校验失败则不改已存记录，也不改运行中的根。
6. 成功返回后弹窗关闭，下一次模型请求的动态上下文即包含新 source 列表；未保存的草稿不会影响 Host 状态。primary 的 cwd 变更只应用于尚未开始 turn 的 blank 顶层会话（见 3.3）。

### 会话生命周期

- 新会话/恢复/fork → `agent/created` → 重算 project → 对 blank 顶层会话按 3.3 的规则应用 primary → 安装 grants；
- 会话 cwd 改变（worktree enter/exit、恢复等）→ `session/event` 的 `workspace-root/change` → 按新的 current cwd 重算 grants；
- Agent 销毁 → `agent/disposed` → 释放 grants 与派生内存；
- 插件卸载 → Cordis 释放所有效果、关闭 domain、释放注册；
- Workspace 删除/重命名：记录按 workspaceId 保留；重命名后仍关联；删除并重新添加目录会得到新 workspaceId（与 Codex 新项目不继承旧项目的语义相近）。
- 移除只改附加配置，不删除磁盘文件。已运行的旧进程保留旧权限，后续工具调用按新 policy 解析；
- 早期 session 入口保留 `add` / `remove` 单步 API 以兼容已有调用与测试；新的工作区 UI 不用它们，改用草稿预览 + 原子 `replace`。

## 8. 与 Codex 的对照

| 能力 | Codex local project | 本插件 v1 |
|---|---|---|
| 多个附加文件夹 | 支持 | 支持 |
| 主目录区分 | primary + Make primary | 支持；插件记录中的 workspace 级 primary，新 chat 从 primary 开始，已有内容的会话/worktree 不迁移 |
| 项目下所有 chat 共享 | 支持 | 支持；所有 source folder 对不同 cwd 的会话都可用 |
| worktree 保留其他文件夹 | 支持 | 支持（按 Workspace/header 项目归属，而非当前 worktree cwd） |
| 读取/编辑/搜索附加文件 | 支持 | 支持；默认搜索需传绝对 `path` |
| 写权限仍受 sandbox | 支持 | 支持；仅扩展 `workspace-write` |
| 项目级管理入口 | 项目菜单 → 编辑项目 | 工作区 `…`/右键菜单 → 管理文件夹 → 编辑工作区弹窗 |
| 编辑后保存 | 在编辑项目弹窗中增删源文件夹，再保存 | 本地草稿增删/校验，保存时 `replace` 原子提交；关闭/取消丢弃草稿 |
| macOS native 目录选择（多选） | 支持 | 原生 `NSOpenPanel` 多选端点；非 native/非 macOS 回退 `uiWorkspace.pickDirectory()` |
| 文件树/Review 显示多仓库 | 支持 | 不包含（仍是主目录文件树/变更视图） |

## 9. 验收标准

1. 在侧边栏工作区菜单选择 **管理文件夹**，打开 **编辑工作区** 弹窗；输入框上方不再显示文件夹 dock。
2. “添加文件夹”直接打开宿主目录选择器（macOS native 支持一次选择多个），没有路径输入框和二次“添加到列表”；选中目录逐个通过 `preview` 校验后进入草稿；点击 **保存** 后 Host 用 `replace` 一次写入 storage domain；取消/关闭不得改动已存记录。
3. 附件列表只在该 workspace 的 Session 上下文出现；新会话创建、会话恢复、fork 后仍存在。
4. 在 `workspace-write` 下，对附件中的文件运行文件工具写操作与 Bash 写命令均成功；移除并保存后后续操作不再有对应额外根。
5. `read-only` 下附件仍可读，但写仍被拒绝。
6. 重复、primary、文件、不存在目录、根目录、非 owner 请求有明确错误且不改变存储。
7. UI 可添加/移除草稿、显示主文件夹标识与不可用状态、把可用附加文件夹设为草稿 primary 并保存；保存成功关闭并播报，不需要刷新页面。
8. 切换 primary 后新 chat 与 DSH 复用的 blank 顶层会话使用新的默认目录；已开始 turn 的已有会话、有内容的 resume/fork 和 worktree 的 cwd 不变，subagent 不跟随；旧 primary 继续作为附加 source 可写。
9. 离开当前 cwd 时（如进入 worktree）所有其他 source folders 继续可写；返回时重新差量同步。
10. 卸载插件后不再有路由、slot、上下文或 grants；重新加载后配置仍在。
11. 在 macOS DSH Desktop 的 **添加工作区** 入口可一次选择多个目录；多选后进入“添加工作区”草稿，可设主文件夹、继续多选/移除，点击 **创建** 后 DSH 打开该 workspace，其余目录作为附加 source 写入；选一个时保持原流程。编辑现有工作区的 **添加文件夹** 在同一 native 面板中也支持一次多选；逐项 preview 通过后一起进入草稿。

## 10. 后续可能演进

- 给 `glob`/`grep` 增加插件级多根搜索包装或工具参数扩展；
- 为文件树/变更 review 增加附加根视图；
- 订阅服务端变更流，让多窗口即时同步；
- 支持远程 execution host 的额外根映射（需要 host 侧 policy 支持）。
