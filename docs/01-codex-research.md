# Codex 多文件夹能力调研

调研时间：2026-12-17。以下内容只依据 OpenAI 的公开文档、Codex 仓库提交和本机安装的 DSH 0.3.0-rc.3 源码；不把第三方对 Codex 的复刻当成 Codex 的行为。

## 1. 结论先行

Codex 的“一个工作区有多个文件夹”并不是让终端 `cwd` 变成多个值，而是：

1. **项目（Project）是一组文件夹的容器**；
2. 其中有一个 **primary folder**，它仍然是默认工作目录；
3. 其余是 **secondary folders**，可以读取、搜索、编辑，但不会成为默认工作目录；
4. 文件访问范围由项目成员关系决定，写入仍受 sandbox / approval 策略约束；
5. 一个项目下的不同 chat 共享同一组文件夹，worktree chat 仍会保留这些附加文件夹。

因此，只允许“用绝对路径写主目录之外的文件”并不等于 Codex 的多文件夹项目。至少还需要项目级的持久化、主/次目录语义、跨会话继承、模型可见性和权限边界。

## 2. Codex 桌面应用：项目级多文件夹

OpenAI 的 [Projects and chats](https://learn.chatgpt.com/docs/projects) 文档在 “Use local projects for folders and codebases” 一节写明：

- 本地项目可以是一个 codebase 或一组 source files；项目**不必**有文件夹，也可以按需附加文件夹。
- 打开项目的菜单，选择 **Edit project**，再选择 **Add folder**，即可附加多个文件夹。
- ChatGPT/Codex 可以**读取并修改每个已附加文件夹**中的文件。
- 指向某个文件夹并选择 **Make primary** 可以改变默认工作目录；新 chat 从 primary folder 开始。
- Codex 只把 primary folder 作为 **Git 操作、`AGENTS.md`、skills、`config.toml` 自动发现**的默认起点；secondary folders 仍可供文件搜索、读取和编辑，但不会自动从那里发现这些项目文件。
- 同一项目下的 chat 共享这些文件夹；从 worktree 启动 chat 时，其他附加文件夹仍然保持附加。
- **Projects 组织工作，sandbox 决定本地命令能读、写和访问什么。** 文档链接到单独的 sandboxing 说明，说明项目成员关系本身不会绕过权限策略。

同一文档也给出了使用建议：相关但分散的工作（例如 app 与文档、网站与后端）适合多文件夹；无关工作更适合独立项目；如果某个 chat 只需要项目的一部分，应拆成不同项目或缩小范围。

### 与 IDE 扩展的区别

同一页的 IDE 分支说，IDE 扩展把打开的 folder/workspace 当作本地项目；在 multi-root workspace 中，由 chat 选择的 workspace root 作为项目根。IDE 的 multi-root 是 IDE 的工作区概念，不能直接等同于桌面应用里“一个本地项目附加多个文件夹”的能力。本项目主要对齐前者，即 **Codex 桌面应用 local project 的多文件夹语义**。

## 3. Codex CLI：主工作目录 + 额外可写根

Codex CLI 没有桌面应用那种 Project 管理 UI，但提供了同一底层的边界扩展能力：

- 全局参数 `--cd/-C` 设置主工作目录；
- 全局参数 `--add-dir <path>` 可以重复，用于给主 workspace 增加额外的可写目录；主工作目录保持不变；
- `--add-dir` 的初始实现把相对路径按当前主 cwd 解析并规范化，然后只在 `workspace-write` 的 `writable_roots` 中追加，不改变 primary cwd，也不会自动变成新的项目根。

依据：

- [Codex Manual 的全局参数表](https://learn.chatgpt.com/docs/codex-manual) 对 `--add-dir` 的描述是 “Grant additional directories write access alongside the main workspace. Repeat for multiple paths.”
- [openai/codex PR #5335: feat: add --add-dir flag for extra writable roots](https://github.com/openai/codex/pull/5335) 的 diff 显示了 `codex --cd apps/frontend --add-dir ../backend --add-dir ../shared` 的示例，以及 `SandboxPolicy::WorkspaceWrite { writable_roots }` 只追加额外根的实现。
- OpenAI 的 [Sandbox 文档](https://learn.chatgpt.com/docs/sandboxing) 也说明：如果需要在多个目录工作，`writable_roots` 可以在不解除 sandbox 的情况下扩展可写位置。

## 4. 归纳出的多文件夹语义

| 维度 | Codex 的行为 | 对 DSH 插件的启示 |
|---|---|---|
| 归属 | 文件夹属于 Project，被该项目下的 chat 共享 | 附件配置不能只保存在某个聊天内存里，应按 workspace 持久化 |
| 主目录 | 始终有一个 primary；新 chat 使用它 | 不改变 DSH 现有的 Session working directory 机制 |
| 次要目录 | 可用于读、搜、改；不自动做项目配置发现 | 明确告诉模型哪些能力仍以主目录为准，尤其搜索/AGENTS 发现 |
| 跨会话 | 同项目的新 chat、worktree chat 保留附件 | Host 需要监听 Agent 创建/恢复/fork，并重新授予运行时权限 |
| 权限 | 文件访问与 sandbox 分开；项目附件不等于越权 | 只在沙箱允许的 `workspace-write` 下扩展可写根，`read-only` 必须保持只读 |
| 管理界面 | 项目菜单中的 Add folder / Make primary | 提供可见的入口与明确的“主/附加”标识，删除只移除附件，不删文件 |
| 组合能力 | 多个附加目录可重复添加 | 数据模型是集合；去重且可逐个移除 |

## 5. 对 DSH 的需求翻译

用户说“现在我的 ds harness，工作区只能有一个文件夹，不像 codex 之类的一样有可以添加多个文件夹”，对应到 DSH 当前模型，需要解决以下五件事：

1. **项目级数据**：给一个 DSH workspace 持久保存一组附加文件夹，而不是只改某一次请求的 cwd。
2. **运行时权限**：对属于该 workspace 的每个 Session 扩展可写根，使 Bash 与文件工具都能访问；恢复、fork、新会话也要自动生效。
3. **模型可见性**：让模型知道附件列表、用绝对路径访问、以及默认搜索仍以主目录为准。
4. **用户界面**：在工作区附近能查看主/附加文件夹，通过目录选择器或路径添加，能移除；不破坏 DSH 原生的 workspace 概念。
5. **安全与边界**：只允许用户本人操作；不会因为克隆一个含配置文件的仓库而自动授予任意目录权限；不能把 `read-only` 变成可写。

本方案不把“多文件夹”实现为多个 cwd，也不改 DSH 原生的 workspace 注册表数据结构，以避免迁移、排序、归档和 Session 归属逻辑被破坏。详见 [02-dsh-analysis.md](02-dsh-analysis.md) 与 [03-design.md](03-design.md)。
