# 工作区多文件夹 / Workspace folders

给一个 DeepSeek Harness workspace 附加多个文件夹，让该 workspace 下的会话都能用绝对路径读写这些目录。可以把已附加目录设为主文件夹（primary）；新 chat 从 primary 开始。DSH“新会话”会复用已有的 blank 顶层会话，这些会话也跟随 primary；已经开始 turn 的会话 cwd 和 DSH workspace 分组都不改变。

适用版本：DSH Desktop / Web **0.3.0-rc.4** 已实测（`engines.dsh: ^0.3.0-rc.3`）。

## 在哪里使用

安装并启用后，管理工作区文件夹的入口在侧边栏的 **工作区** 一级，不在会话输入框上面：

1. 在侧边栏找到目标工作区（例如 `my-project`），点击该行的 `…` 按钮或直接右键；
2. 菜单里选择 **管理文件夹 / Manage folders**（位于“重命名”和“在 Finder 中显示”之间）；
3. **编辑工作区** 弹窗列出 **源文件夹**：
   - **主文件夹 / Primary** 行显示当前 primary 的名称、完整路径和徽标，不能直接移除；默认 primary 是当前 workspace 的原始 path，不可用时显示 **不可用 / Unavailable**；
   - 每个附加文件夹一行，显示名称、完整路径、**设为主文件夹 / Make primary** 按钮和 `×` 移除按钮；目录丢失或变成符号链接时会标 **不可用 / Unavailable**，仍可从列表移除（设为主文件夹会被禁用）；
4. 点击 **添加文件夹 / Add folder** 会**直接打开 DSH 宿主原生目录选择器**。macOS native 面板支持**一次选择一个或多个目录**；没有路径输入框，也没有“选择文件夹…”二级按钮或“添加到列表”步骤；取消选择器不会造成任何修改。
5. 选中目录后会逐个自动规范化/校验并加入本地草稿（尚未生效），焦点回到“添加文件夹”；点附加目录的 `×` 也只是从草稿移除。点 **设为主文件夹 / Make primary** 会把该目录切到 primary 位置、把旧 primary 放进附加列表；这也只是草稿操作，状态区会提示需保存。只有点 **保存 / Save** 才把 primary + paths 作为一个原子 `replace` 写入。关闭/取消会丢弃草稿；没有改动时保存禁用。
6. 焦点、无障碍：目录选择/校验期间显示“正在添加文件夹…”并统一禁用弹窗控件；Esc（或 X、取消、遮罩）关闭弹窗，关闭后焦点返回调用它的控件。移除/成功/错误在 live region 播报；错误用 `role="alert"`；关闭弹窗由焦点圈定与 Escape 处理支持。

直接以 `sessionId` 调用早期 API 的兼容行为仍然保留，但新的工作区 UI 只用 `workspaceId`。

## 添加工作区多选

在侧边栏“工作区”标题旁点 **添加工作区**（`+` 图标）：macOS 原生目录面板支持一次多选文件夹。

- 只选一个文件夹时沿用 DSH 原流程，直接创建/打开该 workspace。
- 选多个文件夹时进入 **添加工作区** 草稿：先选中的文件夹默认是 primary；你可以 **设为主文件夹**、**添加文件夹**（会再次打开多选面板）或 `×` 移除，最后点 **创建**。保存时会先创建 workspace，再把其余目录作为附加 source folders 一次性写入；之后也可在 **管理文件夹** 中继续调整。
- 若 primary 目录已经属于某个现有 workspace，会提示 `该文件夹已经是工作区。请更换主文件夹，或直接打开已有工作区。`，不会覆盖现有设置。
- 多选原生目录面板目前只在 macOS 的原生选择器上启用；DSH 的内置浏览式目录选择器（browse 后端）保持原流程，其他原生平台在没有多选实现时会回退原生单选选择器。

源文件夹是 **workspace 级** 的：同一 workspace 下的所有会话共享。primary 只作用于**尚未开始任何 turn 的顶层 blank 会话**（DSH New chat 会复用这种 blank，包括 `source='resume'`）；已经开始 turn 的当前会话、resume/fork 和 worktree 的 cwd 不会迁移，subagent/side/rewind 也不会跟随 primary。切换 primary 后，会话的额外可写根按“源文件夹 − 当前 cwd”重算。

## 实际语义

- 模型下一次请求会看到完整 source folder 列表、默认 primary、当前会话 working directory 和使用说明；
- 在 `workspace-write` 模式下，Host 通过 DSH 的 `sandboxPolicy.registerWritableRoot` 为 workspace 内的会话注册额外可写根；Bash 与文件工具会按同一个 sandbox policy 生效；
- 在 `read-only` 模式下仍然不能写；本插件不会切换权限模式；
- `read` 等读取操作本来就按绝对路径读取，不受写根限制；
- `glob` / `grep` 默认仍只搜索当前会话 working directory（不一定等于 primary）。搜索其他源文件夹时，需要把该文件夹的**绝对路径**作为 `path` 参数传入；模型上下文会提醒这一点；
- 运行中的旧 Bash 进程会保留旧权限；新的工具调用会读取更新后的根集合。

## 数据与安全

- 配置按 workspace 保存在 DSH 自己的 storage domain `workspace_folders` 中（`DSH_HOME/storages/workspace_folders.json`），不是项目目录中的文件；因此克隆一个仓库不会自动授予任意目录权限；
- 不修改 workspace 的原有注册表、不写 Session 日志、不改 `cordis.patch.yml`；
- 管理 API 是 `/api/workspace-folders`，使用 DSH 的 `auth: 'required'` 并要求 `peer.principal.kind === 'owner'`；非本地 owner 会得到 403；
- 目录路径会被传入模型上下文并由模型使用，请只附加你愿意让模型访问的目录；
- 只接受已存在的目录。重新添加时会规范化符号链接并保存真实路径；文件系统根目录（如 `/`）不允许作为附加目录；
- 嵌套目录不强制拒绝：添加父目录意味着其整个子树都会成为额外可写根，请按需选择；
- 暂不支持在插件退出时删除已持久化的记录；禁用插件会立即撤销运行中的授权和模型上下文。

## 明确不包含

- 改写 DSH Workspace 的 `path`、移动已开始 turn 的会话或 worktree 的 cwd（Make primary 只作用于 blank 顶层会话）；
- 合并所有根目录的默认 `glob`/`grep`；
- 文件树、workspace diff/review 对附加目录的展示；
- 不同 chat 在同一 workspace 中使用不同的文件夹集合；
- 远程 execution host 的额外根；
- Windows 沙箱化进程的额外根（DSH 当前 Windows 限制；本机 macOS 不受影响）。

## 安装

仓库根目录就是 DSH bundle 包（`package.json` 中声明了 `dsh.bundle`）。在 DSH 插件管理器中 **Plugins → Add plugin → Git 仓库** 填入 `https://github.com/yuchengpersonal/dsh-workspace-folders.git` 即可；也可以本地克隆后选择仓库根目录。使用 Host 的 `plugin_manager` 工具时：

```text
install_bundle target = /path/to/dsh-workspace-folders
```

安装后无需重启；在侧边栏任意工作区行上右键或点 `…` 即可看到 **管理文件夹**。配置在 DSH 重启后仍在。

## 验证

在仓库根目录运行：

```sh
node --test tests/*.test.mjs
```

测试覆盖记录 v1/v2 兼容、workspaceId 的预览/整组替换、primary 切换与持久化、blank 顶层会话（含 DSH 复用的 blank）应用 primary、已有内容的 resume/fork 不迁移、worktree cwd 变化后 grants 重算、session 兼容 add/remove、重复/主目录/根目录/文件/不存在目录拒绝、非 owner 403、并发添加不丢失、多选添加文件夹与预览校验、卸载/重载后 grants 重建、目录不可用时的状态，以及 Client 菜单/overlay 注册、双语字典、Make primary 交互和弹窗无障碍契约。完整报告见 [04-verification.md](04-verification.md)。
