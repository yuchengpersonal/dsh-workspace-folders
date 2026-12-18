# 验证记录

验证环境：macOS，DeepSeek Harness Desktop **0.3.0-rc.4**（v0.3.0 复核；早期 UI 验证在 0.3.0-rc.3），profile `desktop`；使用一个本地工作区做验证。

当前版本（v0.3.1）在之前 UI 调整之上增加 **Make primary**、**添加工作区时多选文件夹**，并让 **编辑工作区的添加文件夹** 同样支持一次多选：

1. **移除 composer 上方的文件夹条**，改为 Codex 式的工作区菜单入口 + “编辑工作区”弹窗（源文件夹列表 + 草稿 + 保存）；
2. **添加文件夹改为直接打开宿主目录选择器（支持多选）**——没有路径输入框、没有“选择文件夹…”二级按钮、没有“添加到列表”步骤。选中目录逐个自动校验后一起进入草稿，最后仍由 **保存** 原子提交；
3. **Make primary**——附加行可在草稿中设为主文件夹；保存后新 chat（含 DSH 复用的 blank 顶层会话）从 primary 开始，已开始 turn 的会话/worktree 不迁移。记录 schema 升级为 v2（兼容 v1），授权按“源文件夹 − 会话当前 cwd”同步；
4. **添加工作区可多选文件夹**——macOS 的目录选择器一次可选多个目录，多选后进入可调整 primary 的添加工作区草稿，再创建并写入附加 folders。

详见 [设计文档](03-design.md)。

## 1. 自动化测试

命令（在仓库根目录执行）：

```sh
node --check index.js
node --check client.js
node --check lib/core.js
node --test tests/*.test.mjs
```

最终结果：**18 项测试全部通过**，0 失败（7 项 Client 契约 + 11 项 Host/存储/生命周期测试）。

- **Host / 存储 / 生命周期（11 项）**：记录 schema v1/v2 兼容；会话兼容 add/remove；重复/primary/根/文件/不存在拒绝；并发添加；非 owner/无 peer 403；重载后重新 apply 与 grant 重建；不可用目录；Workspace 隔离与 worktree；Agent 创建/销毁生命周期；primary 设置/回滚/失败保护；blank 顶层会话（含 DSH New chat 的 blank reuse）应用 primary；有内容的 resume/fork、subagent 不迁移；worktree cwd 事件重算授权。
- **多选添加工作区 API**：`POST /api/workspace-folders/pick-folders` 存在且 owner-only；viewer 403，GET 405，非法 title 400（这三项在无原生对话框的路径上验证）；原生实现 macOS 通过 `osascript` 启动带 `allowsMultipleSelection=true` 的 `NSOpenPanel`。
- **Client 多选契约**：native backend 时在三个 directoryFlow hole 以 `priority:-100` 注册并受 `remoteAccess.whenAccess` 门控；browse backend 不替换原流程；hook 级仿真覆盖「多选 → `mode:create` 草稿 → 点击创建 → 权威 `created` 标志 → 一次 `replace` 写 primary/paths → 原 owner onPicked 打开 workspace」；还覆盖 `created:false` 不写、确定性 Host 拒绝的 replace 失败回滚/重试、网络结果不确定时不删除而复用同一 id 重试，以及 `remoteAccess.whenAccess` 的授权/拒绝两条路径。
- **工作区编辑器 API**：`GET ?workspaceId=...` 返回 `workspacePath/primary/primaryAvailable`；`preview` 可用草稿 primary 校验且不落盘；`replace` 用一次 canonical 数组 + primary 整体提交；任一错误路径使整次 `replace` 在写入前失败；旧客户端不传 primary 时保持当前值；成功或清空后，项目内 **所有 live Agents** 的 grants 按源集合与当前 cwd 同步；未知 workspace 返回 `workspace_not_found`；旧的 `sessionId` add/remove 仍通过。
- **Client 契约**：不再向 `conversation.input.dock` 注入；注册 `contextMenus` target=`workspace` 的 `workspace.folders` 菜单贡献（order 150）与 `contextMenu.icon`；注册 `shell.overlay` 的 `workspace-folders-editor`；en/zh key 一致且所有字面 `t('...')` key 有翻译；菜单文案最终为 `管理文件夹` / `Manage folders`（无省略号），footer 说明最终为 `由此工作区的所有会话共享。` / `Shared by every session in this workspace.`；**没有路径输入框 / 无 `type:'text'` / 无 `dialog.pathPlaceholder`**；`addFolder()` 优先 `await pickFolders()` 多选，非 native 后端收到 `picker_unsupported` 才回退 `pickDirectory()`；编辑模式逐个 `preview` 成功后才整批加入草稿；含 Make primary 双语 key、`primary: draftPrimary` 的 preview/replace payload 与 `wsf-editor-make-primary` 按钮。
- **Client 静态无障碍/主题契约**：使用 DSH modal/elevation/radius/theme token；无硬编码 hex/rgb/hsl 颜色；不 import `@deepseek-ai/dsh-client-ui-primitives`；含 `role="dialog"`、`aria-modal`、`aria-labelledby`、`aria-describedby`、`aria-live`、`aria-busy`、`role="status"`、Escape/Tab 焦点处理；不使用 `document.body.appendChild`。
- **多选添加文件夹相关**：`addFolder` 使用 `pickFolders()` 一次取多个路径；native backend 走 Host 多选端点，`picker_unsupported` 时回退 `pickDirectory()`；编辑模式逐个 `preview` 校验，任何无效路径则本次整批不加入；取消选择器不修改草稿；错误保存到 dialog 的 `role="alert"` 区域；`error.picker_failed` 文案不再提示路径输入；批量成功使用 `status.addedMany` 播报。
- **primary 相关**：`folderRecordSchema.parse` 接受 v1 → v2 归一化并校验 primary 与 paths 不重叠；`primary` 覆盖只在 ≠ workspacePath 时写入；切换 primary 后旧 primary 成为附加目录；blank 顶层（DSH `turnBoundaryOf` 的 lastTurn 0/openTurnStartSeq null、无 origin、delegationDepth 0）且 cwd 为 workspacePath 或已附加 source 时，在新会话、reuse resume 和 primary 保存后的 live blank 上调用 `workingDirectory.set`；有内容的会话与首轮前进入的 blank worktree（cwd 不在 source 集合）不迁移；`workspace-root/change` 后重新同步 grants。

## 2. 安装与激活

本地链接插件位置：

```text
/path/to/dsh-workspace-folders
```

UI 重做前后均用 `plugin_manager set_plugin include:workspace-folders enabled: true` 触发 profile recomposition，返回 `application: "applied"`。验证过的状态：

- `cordis_inspect` 的 `conversation.input.dock` occupants 里**不再有** `workspace-folders`（只剩 todo/forge-panel.worktree/goal/queue）；
- `cordis_inspect` 的 `contextMenu.icon` 有 `workspace.folders`、`active: true`；
- 实际侧边栏工作区菜单中已出现 `管理文件夹`。

最终在锁屏/恢复后再次执行 `enabled: false` 然后 `enabled: true`（均 `application: applied`），用于卸载/重建 overlay store、清除测试中打开的弹窗并加载最终代码。

## 3. 运行中 DSH GUI 的验证

### 3.1 Codex 式入口与草稿→保存→移除流程

下面的端到端验证发生在“点击添加文件夹 → 内联输入路径”的阶段；**之后只把 Add 的 UI 改为直接调用原生选择器，Host 的 `preview` / `replace` 接口与保存语义未变**。

1. composer 上方**不再出现**文件夹条；正常显示原生 todo/goal/queue（若有）。
   - 真实 `AXShowMenu` 打开工作区菜单，出现顺序：`重命名` → `管理文件夹` → `在 Finder 中显示` → `归档所有会话` → `删除工作区`；位置符合期望。
2. 选择“管理文件夹”打开 **编辑工作区** 弹窗，真实无障碍树显示：
   - `AXApplicationDialog "编辑工作区"`，标题/工作区名副标题、右上角关闭按钮；
   - “源文件夹” heading + 列表；主文件夹行有名称、`主文件夹` 徽标、完整路径；没有移除按钮；
   - `添加文件夹` 按钮；`取消`、`保存`（无改动时 disabled）；footer 说明后来缩短为一行；
   - 弹窗是居中 560px 卡片，带遮罩、圆角、阴影，与 DSH 自带 modal 视觉一致。
3. 在路径输入阶段输入 `/tmp/workspace-folders-test` 并触发 `preview`：
   - 弹窗源文件列表出现新行（名称 `workspace-folders-test`，路径 `/tmp/workspace-folders-test`，带可访问移除按钮）；
   - live region 出现“已将 workspace-folders-test 加入列表。点击“保存”后生效。”；
   - 此时仍是本地草稿，`workspace_folders.json` 尚未改变。
4. 点 `保存`：Client 发送 `replace`，弹窗关闭；`workspace_folders.json` 写入：
   ```json
   {
     "unit": { "name": "workspace_folders", "version": 1 },
     "tables": {
       "folders": {
         "workspace:<workspace-id>": {
           "version": 1,
           "paths": ["/tmp/workspace-folders-test"]
         }
       }
     }
   }
   ```
   下一次请求上下文的 `Additional workspace folders attached to this project` 与 DSH policy 的 `Additional writable directories` 同时出现，证明保存触发 Host `registerWritableRoot` 同步。
5. 重新打开弹窗：保存的附加目录从存储读回并列出。
6. 在弹窗中点击 × 移除：行消失，状态显示“已将 workspace-folders-test 从列表移除。点击“保存”后生效。”；焦点回到 `添加文件夹`；`保存` 可用。点保存后弹窗关闭，`folders` 变为 `{}`，下一次模型上下文中附加目录与 `Additional writable directories` 消失。
7. 临时目录均已删除；恢复后 `workspace_folders.json` 的 `folders` 为空。

### 3.2 最终一轮：Add folder 直接打开目录选择器

1. 重新应用最终代码后，实际打开工作区菜单：菜单项为 `管理文件夹`（无省略号）。
2. 打开 **编辑工作区** 弹窗：无障碍树中只有 `添加文件夹` 按钮；**没有** `AXTextField`、没有“绝对路径”placeholder、没有“选择文件夹…”二级按钮、没有“添加到列表”；footer 确认为一行 `由此工作区的所有会话共享。`。
3. 通过 AX 点击 `添加文件夹` 后，检查系统进程，出现由 DSH 宿主目录选择器启动的进程：
   `osascript -l JavaScript -e … Select Workspace Directory`，其脚本是 `NSOpenPanel.openPanel`，`canChooseDirectories=true`、`canChooseFiles=false`、`allowsMultipleSelection=false`、`runModal`。
   这证明该按钮**直接打开了宿主原生目录选择器**，不再经过路径输入表单。
4. 屏幕解锁后重新检查最终版本：DSH 已处于**深色主题**，工作区菜单与 **编辑工作区** 弹窗正常显示，仍只有 `添加文件夹` 按钮、无输入框；footer 仍是一行。通过 AX 再点 `添加文件夹`，同样确认出现 `Select Workspace Directory` 的 osascript 进程。尝试用 CUA 的应用级键盘向 NSOpenPanel 发送 Cmd+Shift+G / 路径 / Return，但按键没有送达该进程（进程仍在运行、界面也未离开“正在添加文件夹…”），说明这个 CLI 拥有的原生面板不在 CUA 的可操作应用列表内。
5. 终止本次测试的 osascript 进程后，弹窗变为错误态，真实无障碍树显示“无法打开文件夹选择器，请重试。”，焦点回到 `添加文件夹`；点 `取消` 后弹窗关闭，界面没有残留菜单或对话框。临时目录 `dsh-wsf-picker-final` 已删除。
6. 之前锁屏时曾通过禁用再启用插件卸载/重建 overlay store 清除测试弹窗并加载最终代码；解锁后验证的最终状态成功完成收尾。
7. 所以最终“在原生面板选中目录 → `pickDirectory()` 返回 → `preview` → 自动进入草稿”的现场点击结果**未在真实 GUI 中完全走通**；其中 `pickDirectory` 启动与 CUA 不可操控该面板已确认，`preview` 响应/去重/草稿状态由 Client 静态契约与 Host API 测试覆盖。基础弹窗/草稿/保存流程见 3.1。

## 4. 用户反馈后的打磨

- 菜单 label 最终为 `管理文件夹` / `Manage folders`（去掉省略号），locale meta 同步；
- footer 说明缩短为一行：`由此工作区的所有会话共享。` / `Shared by every session in this workspace.`（较早两行说明被删除）；
- Add folder 流程按反馈改为一步：`添加文件夹` → 直接 `ctx.uiWorkspace.pickDirectory()` 打开目录选择器；无输入框、无“选择文件夹…”二级按钮、无“添加到列表”；选中后自动 `preview` 入草稿，用户最后统一 **保存**；
- 选择/校验中显示“正在添加文件夹…”并禁用控件；取消选择器不会修改草稿；`error.picker_failed` 文案改为“无法打开文件夹选择器，请重试。”，不再建议路径输入；
- 当时 9 项自动化测试在以上修改后通过。

## 5. UX 评审

- 第一轮（composer dock 方案）由独立只读 UX 子代理评审，P1 问题已修；用户随后否定了该入口位置，final 设计改为工作区菜单 + 弹窗。
- 第二轮（工作区菜单 + 弹窗）曾再次发送独立只读 UX 子代理复审，但子代理调用因 `ACCOUNT_QUOTA`（HTTP 402）失败，无外部结论。按 verification 规则由主代理自检（真实截图 + AX tree + 代码）：
  - 入口位置与 Codex 对齐：工作区右键/`…` 菜单中的“管理文件夹”位于重命名之后、Finder 显示/归档/删除之前；
  - 弹窗层级与 DSH 原生 Modal 风格一致：`layer-2` 卡片、遮罩、圆角、elevation；主文件夹 badge、完整路径、移除按钮、添加行、取消/保存、一行说明；浅色与解锁后实际查看的深色主题均正常；
  - 用户反馈的两项文案与直接选择器流程均已落实（见第 4 节）；
  - 解锁后已实际检查深色主题下的菜单与弹窗，布局/层级/对比观感正常（未做自动对比度测量）；真实 native panel 选中流程、小屏/真实读屏器仍未完成，保留为后续。
- 解锁后也没有再次取得独立子代理评审（账户配额仍不可用）。

## 6. 未通过实际 GUI 覆盖的项

- **原生选择器实际选中**：已观察到 Add 按钮启动 `NSOpenPanel` 的 osascript 进程；解锁后在深色主题再次确认。CUA 无法取得该 CLI 面板的应用窗口，应用级键盘也无法送达；终止进程后验证了错误提示与取消关闭。没有通过系统面板实际选中目录返回并观察自动入草稿；`preview` 与草稿状态由自动测试覆盖。
- **Escape / Tab 焦点圈定**：代码与静态契约存在，但没有取得最终版本的可复现键盘关闭证据；此前路径输入阶段多次 AX 焦点读取受 UI/自动化时序影响，未列为通过。
- **保存成功 toast**：保存后弹窗关闭已观察到；`contextMenus.notify` 的 toast 未在一次独立截图中确认（可能已显示/消失）。
- **纯取消丢弃草稿**：设计上取消丢弃草稿；本次主要验证保存、读回和移除保存，未做不保存取消的对比断言。
- **窄屏、触屏、真实读屏器**：未单独验证；CSS 无硬编码颜色并使用 DSH tokens。深色主题已在解锁后实际查看菜单/弹窗。
- **真实重启整个 DSH 进程 / 跨 workspace GUI**：由自动化测试与插件重载覆盖；未关闭 App 重启。
- **非临时目录写试验**：未为测试授予用户个人目录；权限来源由 DSH policy 上下文显示与自动化 `registerWritableRoot` 断言证明。
- **UI 截图**：早先带路径输入框/长说明以及不含 Make primary 的截图已删除；本轮未保留新截图，界面通过运行中 DSH 的 AX tree / 实际按钮操作验证。

## 7. v0.1.1：GitHub 仓库根目录安装修复

DSH 插件页的 **Git 仓库** 输入框会把填写的仓库当作插件包根目录读取。v0.1.0 的 `plugin/package.json` 在 `plugin/` 子目录，仓库根没有 `dsh.bundle` 声明，直接填仓库 URL 会报“这个包没有声明组合包，不能作为插件管理”。v0.1.1 将 DSH bundle 的所有包文件（`package.json`、`index.js`、`client.js`、以及 `lib/`、`locale/`、`tests/` 等）提升到仓库根目录；把该仓库 URL 或克隆后的仓库根目录交给插件管理器时，`dsh.bundle` 可被直接发现。

调整后在本机以仓库根目录重新安装：`@local/dsh-workspace-folders@0.1.1`，插件启用并应用成功；9 项自动化测试全部通过。v0.1.0 的旧 layout 保留在历史上的 tag/release 中，不建议再从根 URL 安装该 tag。

## 8. v0.2.0：Make primary 与独立审查修复

### 审查后修复

- **草稿 primary 显示错误**：顶部主行现在渲染 `draftPrimary` / `draftPrimaryAvailable`，不再是加载时的 `state.primary`；点击“设为主文件夹”后，新 primary 成为唯一主行，旧 primary 只作为一条附加行出现，且不显示移除按钮。
- **primary 根目录防护**：`resolveRequestedPrimary` 和 record v2 schema 都拒绝把 `/`（或盘符根）设为覆盖 primary，避免新会话的 workspace-write 根变成整个文件系统。
- **DSH“新会话”复用 blank**：DSH 会复用未开始 turn 的 blank Session，因此此前仅 `source === 'startup'` 的条件会漏掉一半新会话。现在按 DSH 自己的 `turnBoundaryOf`（`lastTurn === 0`、`openTurnStartSeq === null`）判断：顶层 blank 且 cwd 为 workspacePath / 已附加 source（含 resume/reuse 和 primary 变更时的 live blank）跟随 primary；已开始任何 turn 的会话、有历史的 resume/fork、subagent/side/rewind 不迁移。DSH Forge 首轮前的 blank worktree cwd 不在 source 集合，也不迁移。
- **dispose 竞态**：新增 `disposedAgents` 与 session 级串行锁；`syncProject`、`agent/created`、初始化与授权注册在异步等待前后都检查 Agent 是否仍 live，避免给已 dispose 的 Agent 重绑 grant、让下一个同 id 会话丢失授权。
- **其他**：选择器抛错保留“无法打开文件夹选择器”的专用错误；Make primary 的 `aria-label` / title 带完整路径；directory-only fallback 禁止写 primary；preview 可带草稿 primary；project/session 分别加锁。

### 自动化验证

`node --check` 通过；`node --test tests/*.test.mjs` 为 **12/12 通过**。新增覆盖：v1→v2 记录解析与根 primary 拒绝、primary 的原子 replace/旧客户端省略 primary、blank 顶层会话在 resume/reuse 下跟随 primary、非 blank resume 不迁移、subagent 不迁移、worktree `workspace-root/change` 后 grants 重算、dispose 后同 id 新 Agent 可重新获得授权。

### 真实界面验证（macOS，运行中的 DSH）

1. 以两个临时目录作为附加文件夹（不显示在最终交付中），打开 **管理文件夹**：当时真实 AX tree 显示 “新会话从主文件夹开始。” 提示（v0.3.1 已按后续反馈移除）、每行 **设为主文件夹** 按钮及带完整路径的 aria-label；旧 primary 行不能移除。
2. 点击 alpha 行的 **设为主文件夹**：AX tree 顶部主行立刻变为 alpha，旧 primary 只出现一次且带 **设为主文件夹** / ×；附加行变为旧 primary 与 beta；aria-live 播报“已将 dsh-wsf-primary-ui-alpha 设为主文件夹。点击“保存”后生效。”
3. 点击 **保存**：弹窗关闭，toast 显示“工作区文件夹已保存。”；storage 中记录变为 `version:2, primary: alpha, paths:[old primary, beta]`；系统工作区上下文立即把 alpha 标为 `(default for new sessions)`，当前会话 cwd 仍是原 workspace path。
4. 点击 **新建会话**：当时没有可复用的已有 blank，DSH 新建了一个 blank session；解压其 session v4 日志确认 `workspace-root/change → cwd=…/dsh-wsf-primary-ui-alpha`，证明 New chat 的新 blank 路径跟随 primary；随后切回原会话。DSH 复用已有 blank（`source=resume`）的路径由第 12 项自动化测试覆盖。
5. 恢复测试前 storage（unit v1、folders 空），并将临时目录删除；重新启用插件后，该 blank 测试会话的 `workspace-root/change` 回到 workspacePath（blank 会话继续跟随默认 primary）。

### 已知未/未完整覆盖

- 原生 NSOpenPanel 内实际选中目录仍不可由 CUA 操作（见第 3.2 节）；本轮添加功能走了 API 测试和真实 UI 的 primary 按钮，不涉及选择器内点击。
- 有历史的会话、有内容的 fork 和 worktree 的 cwd 未被 primary 迁移：由单元测试与本地 running DSH 当前会话观察验证；工作树本身的交互未在本轮重走创建流程。
- 真实读屏器未运行；已用 AX tree 验证 label 含完整路径、aria-live 播报和焦点恢复路径。
- 非阻塞边界：正常 UI 总会把旧 primary 作为附加 source 保留，因此旧 primary 上的 blank 继续跟随；只有 API 调用者手动把旧 primary 从 paths 删除时，该旧路径上的 blank 才不再跟随。若用户显式把 worktree 路径添加为 source，该路径上的 blank 也会按 source 规则跟随 primary。

## 9. v0.3.0：新增“多文件夹”添加工作区

### 实现

- 当 DSH 页面广告 `__DSH_DIRECTORY_PICKER_BACKEND__.kind === 'native'` 时，Client 以 `priority: -100` 接管 `sidebar.workspaces.directoryFlow`、`workspace.picker.directoryFlow`、`conversation.hero.workspace.directoryFlow` 三个 hole（并受 `remoteAccess.whenAccess('directoryPicker/pick', ...)` 门控）；browse 后端继续使用 DSH 原流程。旧占用者仍在但 inactive，插件卸载/禁用后可恢复。
- Host 新增 `POST /api/workspace-folders/pick-folders`（owner-only）。macOS 使用 `osascript` + `NSOpenPanel`，`allowsMultipleSelection = true`、`canChooseDirectories = true`、`canChooseFiles = false`，返回 canonical paths 和 available 状态。端点不会写 storage 或创建 workspace。
- 选 1 个目录：继续使用原有的 `onPicked(path)` adopt 流程。选多个：打开同一个 **编辑工作区** Modal 的 create 草稿（标题 **添加工作区**，primary 默认为第一个选中目录，其余是附加目录）；可以 **设为主文件夹**、**添加文件夹**（再次多选）或 `×`。点击 **创建** 先通过 Remote `create` 的权威 `created:true` 建立 workspace，再以 `workspaceId` 调用 `replace` 写入 primary+paths，最后用原 owner 的 `onPicked` 以 DSH 正常流程打开。若 `created:false`（已有 workspace），Client 用 `workspace_exists` 拒绝覆盖且不写任何 record；replace 失败会回滚本次新建的 workspace，清理失败时保留同一 id 供重试。
- Platform fallback：非 macOS native 后端收到 `picker_unsupported` 时回退 `ctx.uiWorkspace.pickDirectory()` 的原生单选流程；browse 后端不注册 override。
- 新端点使用同一 owner 认证、限并发 `picker_busy`、并返回结构化 `picker_failed`；title 仅为 argv，不执行命令。

### 验证

- v0.3.0 当时 15/15 自动测试通过（4 Client + 11 Host）。新增 hook 仿真通过：多选两个目录 → create draft（primary `/private/tmp/one`，附加 `/private/tmp/two`）→ 点击创建 → `workspace.create('/private/tmp/one')` → `replace(workspaceId='ws-created', primary=one, paths=[two])` → `onPicked(one)` → notify。另测 native/browse slot 注册差异，以及多选 API 的 owner/方法/参数拒绝。
- 在运行中的 DSH 中重新加载后，`cordis_inspect` 的 `sidebar.workspaces.directoryFlow` occupants 显示我们的 `priority:-100 active:true`，原 `priority:0 active:false`；其他两个 hole 同源注册。
- 真实点击 `添加工作区` 后系统出现 `/usr/bin/osascript -l JavaScript ...` 进程，`ps` 确认脚本参数为 `allowsMultipleSelection = true`。终止该选择进程后，DSH 的 **无法打开文件夹** 对话框显示“无法打开文件夹选择器，请重试。”；点击“取消”后关闭，随后再次点击 `添加工作区` 能重新启动原生多选面板。测试后已再次关闭面板和错误对话框，未创建 workspace、未改 storage。
- 限制：CUA 无法控制该 `NSOpenPanel`（CLI 进程不属于可操作应用），因此没有在真实 macOS 面板中实际勾选两个目录并点击“打开”；多选后的启动、草稿、创建和附加目录写入由 hook 仿真与 Host API 测试覆盖。浏览式后端和 Windows/Linux 原生多选不在本轮的实测范围。

## 10. v0.3.1：编辑工作区的“添加文件夹”也支持多选

用户反馈截图确认：编辑已有工作区弹窗里的 **添加文件夹** 仍会打开单选面板。现在该入口与“添加工作区”的多选实现共用同一 Host 端点与 native 门控：

- `addFolder()` 在 native backend 先调用 `pickFoldersFromHost()`（`/api/workspace-folders/pick-folders`）；收到 1..N 个目录后，编辑模式逐个用现有 `{ action: 'preview', workspaceId, path, primary: draftPrimary }` 校验并 canonical 化。任一无效/重复/等于 primary 则本次整批不加入，错误显示在弹窗的 `role="alert"` 区。
- 全部成功后一次性追加到本地草稿，live region 使用 `status.addedMany`（中文“已将 {count} 个文件夹加入列表。点击“保存”后生效。”）；仍然只是草稿，点 **保存** 才执行原子 `replace`。
- 选择器取消不修改草稿；`validating` 期间统一禁用控件；在非 native backend 或非 macOS native 收到 `picker_unsupported` 时回退原 `uiWorkspace.pickDirectory()` 单选流程。macOS browse 后端不会因为本改动打开原生多选（`pickFoldersFromHost` 先检查 native advertisement）。
- 创建草稿 mode 因 workspace 尚不存在，不加 preview；直接使用 Host 多选端点返回的 canonical 目录。

### 自动化验证

- `node --test tests/*.test.mjs`：**18/18 通过**（7 项 Client + 11 项 Host）。
- 新增 hook 级仿真覆盖编辑路径：加载已有 workspace → 点击 **添加文件夹** → 调用 `pick-folders` → 对 `/private/tmp/a` 与 `/private/tmp/b` 发出两条 preview（`workspaceId`、`primary` 为当前值）→ 重渲染草稿同时出现 a/b 与 `status.addedMany`。
- Client 静态契约同时断言 `addFolder` 优先 `pickFolders()`、保留 `picker_unsupported` 回退、`status.addedMany` 双语 key。
- 仍未在真实 macOS 面板中自动勾选多个目录并点“打开”（与第 9 节相同：该 CLI NSOpenPanel 不受 CUA 控制）；多选返回后的草稿流程由上一条仿真覆盖。本轮未重新操作真实编辑弹窗，因为该窗口当时正被用户占用；插件已重新加载到最新代码。

## 11. 发布前独立审查修复

在发布 v0.3.1 前做了独立只读审查，并修正了以下问题；当前 `node --test tests/*.test.mjs` 为 **18/18 通过**（7 Client + 11 Host）。

1. **防止 stale snapshot 覆盖已有 workspace（高）**：此前只用 `workspaces.list.getSnapshot().items` 判断目录是否已有 workspace；列表在 pending/error/落后或另一个窗口刚创建时可能遗漏，随后 `workspaces.create` 会幂等返回已有 workspaceId，`replace` 就会覆盖其文件夹配置。DSH 的 Workspace Controller `create` 响应自带权威 `created` 字段，但 `IWorkspaces` 客户端封装会丢掉它。现在 Client 直接调用 `ctx.remote.workspace.create({ path })`：`created !== true` 即 `workspace_exists`，不调用 `replace`。新增仿真验证“客户端列表为空、但 create 返回 created:false”时没有任何 folder replace。 Cordis 对嵌套服务路径单独检查 `inject`：插件 `inject` 必须包含 `remote` 与 `remote.workspace`（实测只注入顶层 `remote` 会在读取 `remote.workspace` 时被拒绝）；已补齐并通过重新加载确认 directoryFlow 仍由插件占用。
2. **失败不留下孤儿 workspace（中）**：先 create 后 replace 校验失败时会留下刚创建的 workspace。现在只有 `created:true` 的那次创建才会在 replace 返回明确写入前拒绝（`SAFE_ROLLBACK_CODES`，validate 不写 storage）后调用 `workspaces.delete` 回滚；网络/unknown/internal_error 若被误当拒绝就可能删掉已写入的 workspace，因此保留 id 用同一幂等 replace 重试。清理成功可重新创建，清理失败保留同一 id 供重试，避免第二个。若失败后换 primary，保存前先清理旧的临时 workspace，清理失败则停止。新增仿真覆盖 network 不确定失败不删除 → folder_not_found 拒绝 → delete → 重试成功，并断言不会重复创建。
3. **picker 生命周期（中）**：native 多选进程现在接收 `AbortController.signal`，响应关闭/页面刷新/HMR 卸载会 abort 并终止 `osascript`；插件卸载 effect 也会 abort 当前请求。原实现仅靠 `pickerRunning` 单飞，客户端取消或插件重载时可能遗留面板。该路径由代码检查覆盖，尚未做可自动化的原生面板 aborted 回归。
4. **测试/文档补强（低）**：`remoteAccess.whenAccess('directoryPicker/pick', ...)` 已由测试确认被调用、返回 3 个 disposer；未授权回调不执行时不注册多选 occupants。`workspace_exists` 的权威 create 分支、rollback/retry 已有 hook 级仿真。README 仍只声明 macOS native 支持。
5. **界面反馈**：按用户要求移除“新会话从主文件夹开始。”的 UI 提示（en/zh translation、JSX、样式与测试同步删去）；语义仍保留在文档中。
