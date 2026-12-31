---
packages:
  "@agent-stash/dsh-message-edit": patch
---

## 修复新版 DSH 无法创建消息版本的问题

消息编辑、重新生成和重试现在通过 DSH 的会话数据接口创建分支。新版本继承修改回合之前的历史，并保留与原会话的关联。
