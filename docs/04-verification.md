# 验证记录

验证环境：macOS，DeepSeek Harness Desktop **0.3.0-rc.3**，profile `desktop`；使用一个本地工作区做验证。

本版本根据用户反馈进行了两轮 UI 调整：

1. **移除 composer 上方的文件夹条**，改为 Codex 式的工作区菜单入口 + “编辑工作区”弹窗（源文件夹列表 + 草稿 + 保存）；
2. **添加文件夹改为直接打开宿主目录选择器**——没有路径输入框、没有“选择文件夹…”二级按钮、没有“添加到列表”步骤。选择后自动校验进入草稿，最后仍由 **保存** 原子提交。

详见 [设计文档](03-design.md)。

## 1. 自动化测试

命令（在仓库根目录执行）：

```sh
node --check index.js
node --check client.js
node --check lib/core.js
node --test tests/*.test.mjs
```

最终结果：**9 项测试全部通过**，0 失败（2 项 Client 契约 + 7 项 Host/存储/生命周期测试）。

- **Host / 存储 / 生命周期（7 项）**：记录 schema；会话兼容 add/remove；重复/primary/根/文件/不存在拒绝；并发添加；非 owner/无 peer 403；重载后重新 apply 与 grant 重建；不可用目录；Workspace 隔离与 worktree；Agent 创建/销毁生命周期。
- **工作区编辑器 API**：`GET ?workspaceId=...`；`preview` 只校验、规范化且不落盘；`replace` 用一次 canonical 数组整体提交；任一错误路径（如 `../missing` 或重复项）使整次 `replace` 在写入前失败；成功或清空后，项目内 **所有 live Agents** 的 grants 同步更新；未知 workspace 返回 `workspace_not_found`；旧的 `sessionId` add/remove 仍通过。
- **Client 契约**：不再向 `conversation.input.dock` 注入；注册 `contextMenus` target=`workspace` 的 `workspace.folders` 菜单贡献（order 150）与 `contextMenu.icon`；注册 `shell.overlay` 的 `workspace-folders-editor`；en/zh key 一致且所有字面 `t('...')` key 有翻译；菜单文案最终为 `管理文件夹` / `Manage folders`（无省略号），footer 说明最终为 `由此工作区的所有会话共享。` / `Shared by every session in this workspace.`；**没有路径输入框 / 无 `type:'text'` / 无 `dialog.pathPlaceholder`**；`addFolder()` 先 `await pickDirectory()`，再 `preview`，成功才加入草稿。
- **Client 静态无障碍/主题契约**：使用 DSH modal/elevation/radius/theme token；无硬编码 hex/rgb/hsl 颜色；不 import `@deepseek-ai/dsh-client-ui-primitives`；含 `role="dialog"`、`aria-modal`、`aria-labelledby`、`aria-describedby`、`aria-live`、`aria-busy`、`role="status"`、Escape/Tab 焦点处理；不使用 `document.body.appendChild`。
- **直接选择器相关**：`addFolder` 仅在 `pickDirectory()` 返回非空字符串时调用 `preview`；取消选择器不修改草稿；错误保存到 dialog 的 `role="alert"` 区域；`error.picker_failed` 文案不再提示路径输入。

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

![最终编辑工作区弹窗（深色主题；无路径输入框，footer 一行）](assets/final-editor-dark.jpg)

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
- 9 项自动化测试在以上修改后通过。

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
- **旧 UI 截图**：早先带路径输入框/长说明的截图已删除；本文件只保留最终深色主题的编辑工作区截图。

## 7. v0.1.1：GitHub 仓库根目录安装修复

DSH 插件页的 **Git 仓库** 输入框会把填写的仓库当作插件包根目录读取。v0.1.0 的 `plugin/package.json` 在 `plugin/` 子目录，仓库根没有 `dsh.bundle` 声明，直接填仓库 URL 会报“这个包没有声明组合包，不能作为插件管理”。v0.1.1 将 DSH bundle 的所有包文件（`package.json`、`index.js`、`client.js`、以及 `lib/`、`locale/`、`tests/` 等）提升到仓库根目录；把该仓库 URL 或克隆后的仓库根目录交给插件管理器时，`dsh.bundle` 可被直接发现。

调整后在本机以仓库根目录重新安装：`@local/dsh-workspace-folders@0.1.1`，插件启用并应用成功；9 项自动化测试全部通过。v0.1.0 的旧 layout 保留在历史上的 tag/release 中，不建议再从根 URL 安装该 tag。
