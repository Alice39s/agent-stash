## @agent-stash/dsh-message-edit@0.5.1

### 修复新版 DSH 无法创建消息版本的问题

消息编辑、重新生成和重试现在通过 DSH 的会话数据接口创建分支。新版本继承修改回合之前的历史，并保留与原会话的关联。

只改过首轮助手回复的版本，重启 DSH 后也能继续编辑。

## @agent-stash/dsh-message-edit@0.5.0

### DSH 版本要求

- `package.json` 的 `peerDependencies` 声明可选的 `@deepseek-ai/dsh`，范围与 `engines.dsh` 相同。从 `peerDependencies` 读取兼容声明的插件市场也能显示插件支持的 DSH 版本，安装时不会额外装上 DSH。

## @agent-stash/dsh-message-edit@0.4.1

### 插件简介

插件列表里的简介改为一句话：

- /init：用其他 Coding Agent 的 /init 预设分析项目，写出 AGENTS.md
- Prompt 回溯：按 ↑↓ 翻看当前会话发过的 Prompt
- Prompt 自动补全：用所有会话的历史 Prompt 补全输入内容
- 提示词增强器：一键润色、结构化、提炼 Prompt 草稿的核心内容
- Agent Stash 基础核心框架：统一设置 Agent Stash 插件的面板、补全灰字与动画
- 消息编辑：编辑消息、重新生成回复或重试回合，改动另存为可切换的版本
- 经验提炼器：从已结束的会话里提炼可复用的流程，审核后存为 Skill

## @agent-stash/dsh-message-edit@0.4.0

### 消息编辑：报错或停止的消息也能改了重发

- 回合报错、被停止或没有文字回复时，DSH 不显示消息动作行。插件在这样的回合末尾放上「编辑消息」与「重试本回合」：编辑只改本回合的用户消息，保存后从这一回合之前另开一个版本，按改后的消息重新生成。重试按原消息重发。
- 标题栏与时间线工具栏的「重新生成」改为针对最后一个由用户消息触发的回合。这一回合报错或被停止、没有回复时，同样按原消息重新生成。
- DSH 0.1.0-rc.3 与 Desktop 0.2.1-rc.3 都支持。

## @agent-stash/dsh-message-edit@0.3.1

### DSH 插件页的名称与图标

- `@agent-stash/init` 在 DSH 插件页和插件索引里显示为「/init」，与它添加的命令同名。
- `/init` 与「消息编辑」使用新图标，画法与 DSH 官方插件图标一致：透明底、蓝色渐变主体、青色点缀。

## @agent-stash/dsh-message-edit@0.3.0

### 发布到 npm

- 仓库根包以 `@agent-stash/init` 发布到 npm，DSH 插件行随之改名为 `@agent-stash/init/dsh/init`。从 `github:Alice39s/agent-stash` 装过的 DSH profile 需要按新包名重装一次；`agent-stash` 命令名与各 Agent 的配置路径不变。
- 两个包都由 GitHub Actions 经 npm trusted publishing 发布，附带 provenance。
- DSH 插件索引改为列出两个 npm 包的发布版本。

### 新增 DSH 消息编辑插件

- `@agent-stash/dsh-message-edit` 基于 [Moeblack/dsh-message-edit](https://github.com/Moeblack/dsh-message-edit) 0.2.3 开发，同一份构建产物支持 DSH 0.1.0-rc.3 与 DSH Desktop 0.2.1-rc.3。
- 编辑用户消息或助手回复、重新生成最后的回复、重试任意回合，每次改动都从该回合之前另开一个会话版本，原版本保持不变。
- 会话视图里新增「时间线」视图，列出可编辑的回合与版本树；标题栏可以在上一版本与下一版本之间切换；已结束的助手消息动作行里有编辑与重试按钮。
- 版本记录存进 DSH 的 storage domain，会话日志里只有 DSH 内置事件，卸载插件后会话照常打开。
