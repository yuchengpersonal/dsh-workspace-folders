# DSH 现状与扩展点分析

分析对象：本机正在运行的 DeepSeek Harness Desktop，版本 **0.3.0-rc.3**（`DSH_INSTALL_DIR` 指向 `app.asar` 内的 `@deepseek-ai/dsh`，`cordis_inspect Runtime.getVersion` 与 `package.json` 一致），profile 为 `desktop`。以下是阅读安装包 README/源码并用 `cordis_inspect` 查看实时服务后的结论。本文件在 UI 修订后已更新：最终界面使用工作区菜单 + 弹窗，不再使用 composer dock。

## 1. 当前的工作区模型

### 1.1 Session 只有一个 working directory

`@deepseek-ai/dsh-working-directory` 的服务说明明确写着：**A Session works in one directory**。相对路径、写边界、文件视图和发现逻辑都围绕它。`workingDirectory.get(session)` 返回最后一个 Host 移动后的目录；Session header 的 `cwd` 是原始项目。

因此不能通过把 cwd 改成“多值”实现需求。强行新增会话事件类型也不合适：DSH 只为插件记录允许 `plugin:` 前缀和 `ignorable` 标记，普通未知事件会影响日志重开。

### 1.2 Workspace 是项目级记录

`ctx.workspaceRegistry` 是 durable workspace registry：

- 一个 Workspace 有 `id`、规范化的 `path`、`title`、`sessionIds`；
- Session 通过其 header 中记录目录的 canonical path 归入 Workspace；
- 创建、排序、重命名、归档、删除是另一套业务；删除 Workspace 不删文件也不删 Session。

这说明合适的归属层是 Workspace（项目），不是单个 Session。但 Workspace 现有记录没有“额外文件夹”字段；直接修改它的数据结构会牵扯 domain version、迁移和现有消费者，所以插件应建立自己的附加数据，并引用 Workspace 身份。

## 2. 可用的安全扩展点

### 2.1 `sandboxPolicy.registerWritableRoot(session, directory)`

这是 DSH 为单 Session 扩展可写根准备的正式接口，正好对应需求：

```text
ctx.sandboxPolicy.registerWritableRoot(session, directory): () => void
```

根据实时服务说明与 `@deepseek-ai/dsh-sandbox-policy` README：

- 它为**指定 Session** 的后续 `workspace-write` 操作增加一个物理绝对目录；
- 返回 Cordis effect disposer，插件卸载或显式释放只撤销对应注册；
- `read-only` 保持不变，仍拒绝一切写入；`danger-full-access` 本来就不受限；
- 已解析的操作与已运行的进程保留其旧权限；之后的操作才读取新的根集合；
- 注册不写 Session 日志、不跨重启/恢复/fork 继承；Host 插件必须在 Agent 创建时重新注册；
- macOS 上该根集合同时被文件沙箱和 Bash Seatbelt 使用；Windows 的额外根对文件工具有效，但沙箱化进程仍不生效（本机是 macOS）；
- 同一服务在 `workspace-write` 的模型上下文中自动列出 “Additional writable directories: [...]”。

这使我们无需修改 DSH 应用本体，就能让 Bash、`read`/`write`/`edit`/`apply_patch` 真正访问附加目录，而且不绕过 sandbox 模式。

### 2.2 文件系统读取与搜索

- `dsh-fs-sandbox` 的写 fencing 只约束 mutation（write/edit/patch/delete/move）；**读取不设根限制**。所以 `read` 用绝对路径可以读取任意可读文件，而写操作必须命中 workspace root、额外 writable roots 或平台临时目录。
- `read` 的说明：**相对路径使用 Session 当前 cwd；目录变化不改变 sandbox 权限根**。Host 注册额外根只影响写边界，不改变“主目录”的定义。
- `glob` / `grep` 默认从 Session 当前 cwd 搜索；参数中的 `path` 可以给绝对路径。README 还说明搜索结果路径会相对 workdir 显示；对附加目录应显式传绝对 `path`。
- 因此多文件夹的“可发现性”不能只靠权限：模型上下文必须说明附加目录，并说明默认搜索不会自动合并这些目录，搜它们时要传 `path`。

### 2.3 模型可见的动态上下文

`ctx.systemPrompt.context({ name, order, required, interpolate, text })` 可以在每次组装请求时读取最新值，并进入 runtime context 快照。`dsh-working-directory-context` 正是如此：

- 不需要新增 Session event；
- 附件列表改变后，下一次请求会刷新上下文；
- 设置为 `required: true` 可避免普通运行时上下文被压缩时丢失目录信息（实现上仍建议保持文本简短）。

方案使用它展示附加文件夹列表和访问说明；不接管 `system-prompt/assemble` 这个更强、容易破坏其他贡献者的机制。

### 2.4 界面扩展点

- **工作区菜单（最终入口）**：`@deepseek-ai/dsh-client-ui-context-menu` 提供 `ctx.contextMenus.register({ id, target: 'workspace', order, resolve, observe })` 数据型贡献；DSH 自带的重命名/归档全部会话/删除工作区就是这一机制（order 100/250/300）。目标类型由 `ui-workspace` 声明为 `{ workspaceId, path, displayTitle }`，右键和 `…` 按钮共用。贡献返回 `{ id, label, icon, run }`，`run` 只负责打开插件自己的弹窗 store；还可以用 `ctx.slots.inject('contextMenu.icon', ...)` 注册图标。这样入口在侧边栏工作区级，与 Codex 的“项目菜单 → 编辑项目”一致。
- **根级浮层（最终弹窗承载点）**：`shell.overlay` 是 `root` scope 的 list slot，渲染在 AppFrame 的 `overlayLayer` 内（绝对定位、`z-index:20`、pointer-events 默认关闭）。插件注册 `id: 'workspace-folders-editor'` 的组件；组件按内部 store 打开/关闭，渲染自己的遮罩与 `role="dialog" aria-modal="true"` 卡片。DSH 用 `[role="dialog"][aria-modal="true"]` 识别当前模态并限制快捷键，所以弹窗能正确阻断全局命令。DSH 自带 WorkspaceDialogs 也注册在该层，Dialog 的焦点/遮罩/标题行为可参照 `dsh-client-ui-primitives/src/client/Modal.tsx` 与 `useModalLayer.ts`（只复制行为与样式 token，不 import 包）。
- Client `uiWorkspace.pickDirectory(): Promise<string | null>` 已经提供目录选择能力，能复用宿主的目录选择器，不自行实现文件浏览。
- Client 端可以注册 `locale`，在 slot 注册项中指定 `locale: NS`，从而随宿主语言切换。
- 规则要求：不导入 `dsh-client-ui-primitives`，不替换 `root`/整块 sidebar，不把页面渲染进 iframe；本项目只占据一个 `shell.overlay` 条目和一个 `contextMenu.icon` 键，不注入 session 级 dock。样式复用 DSH 的 modal/theme token（`--dsw-alias-*`、`--dsw-elevation-prominent`、`--dsw-radius-panel`、`--dsw-mask-blur`、`--dsw-focus-ring-*`、`--dsh-frame-overlay-top` 等，详见设计文档第 6 节）。
- `conversation.input.dock` 仍然存在的 todo/goal/queue 使用它，但本插件在用户反馈后已移除该入口（此前版本的入口属于 UI 取舍，现已不再使用）。

### 2.5 持久化

DSH base bundle 已挂载：

- `ctx.storage`（storage hub）；
- `@deepseek-ai/dsh-storage-json`，root 在 `DSH_HOME/storages`；
- `ctx.storageDomain`，默认 backend 为 `json`。

`storageDomain.open(spec)` 使用声明式 domain 和 zod 风格的 `parse()` schema：打开时验证已存记录，写入后先 durable 再更新内存。当前只读检查看到 `workspace.json` 等数据文件，尚无 `workspace_folders.json`，domain 名可用。

插件选择独立 domain `workspace_folders`，不改 Workspace 的 `workspace` domain，也不读取/改写用户的 `cordis.patch.yml`。

## 3. HTTP 路由与认证

`@deepseek-ai/dsh-host-webserver` 支持 exact/prefix 路由；Connection 对匹配到的路由做来源检查与认证，路由声明 `auth: 'required'` 后会拿到已认证的 `peer`。`peer.principal.kind === 'owner'` 表示本地 Host 所有者。

项目路由可采用：

- exact path `/api/workspace-folders`；
- `auth: 'required'`；
- 在 handler 中再次要求 `peer.principal.kind === 'owner'`，非 owner 返回 403；
- 不改 `/api` prefix 路由本身；exact 路由会先于 prefix 匹配。

这样 UI 可与 Host 交互，而不用为插件生成 Typert Remote 代码或绕开认证。

## 4. 为何不改这些地方

| 候选 | 不采用的原因 |
|---|---|
| 把 Session cwd 切到父目录或软链接聚合目录 | relative path、Git 根、`AGENTS.md`/skills 发现、workspace 归属和文件树都会改变；也容易破坏写边界 |
| 给 Session 加新的自定义事件类型保存目录集 | 普通未知事件不是 `ignorable`，旧读端/重开会受影响；插件应优先使用已有业务事件或外部 durable storage |
| 直接修 Workspace domain | 需要迁移与版本兼容，而且 Workspace 的消费者不一定想理解“多根” |
| 在 `system-prompt/assemble` 中替换整个上下文 | 风险高、顺序敏感；`ctx.systemPrompt.context` 已足够表达动态附件列表 |
| 在项目目录里放可执行的“附件目录配置” | 克隆不可信仓库即可诱导 DSH 授予任意目录写权限；用户确认的管理动作应写入用户 profile 的受控存储 |
| 只改 prompt 让模型直接写绝对路径 | 会被 `fs-sandbox` 与 Bash sandbox 拒绝；提示文本不是权限 |

## 5. 源码与文档索引

以下路径均来自本机 `DSH_INSTALL_DIR/../` 作用域内的包目录（实际位于 `app.asar`）：

- `dsh-working-directory/README.md`、`dsh-working-directory/src/index.ts`
- `dsh-workspace/README.md`、`dsh-workspace/src/index.ts`
- `dsh-sandbox-policy/README.md`、`dsh-sandbox-policy/src/index.ts`
- `dsh-fs-sandbox/README.md`
- `dsh-tool-fs/README.md`
- `dsh-tool-fs-search/README.md`
- `dsh-system-prompt/src/index.ts`
- `dsh-host-webserver/README.md`、`src/index.ts`
- `dsh-storage-domain/README.md`、`src/index.ts`
- `dsh-client-ui-workspace/README.md`、`dsh-client-ui-conversation` / `dsh-client-ui-slots` 的实时 slot 目录
- `dsh-client-ui-context-menu/README.md`、`src/client/{types,View,index}.ts(x)`、`dsh-client-ui-workspace/src/client/index.ts` 的 workspace 菜单与 `ui-workspace/src/client/contract/slots.ts`
- `dsh-client-ui-primitives/src/client/{Modal.tsx,Modal.module.css,useModalLayer.ts}`、`dsh-client-ui-layout/src/client/index.ts`（`shell.overlay`）与 `dsh-client-shortcuts/src/client/dom.ts`（模态检测）

实时确认（`cordis_inspect`）：`workingDirectory`、`workspaceRegistry`、`workspaceController`、`workspaceFiles`、`sandboxPolicy`、`storageDomain` 均存在；Client `uiWorkspace.pickDirectory`、`uiWorkspace.listDirectory` 存在；Client `shell.overlay`、`contextMenu.icon` 可用；真实工作区的右键菜单中已出现本插件 `管理文件夹`（order 150，位于重命名与 Finder 显示之间）；`shell.overlay` 中存在本插件 `workspace-folders-editor`。`conversation.input.dock` 不再占用。
