---
packages:
  "@agent-stash/dsh-recall": patch
  "@agent-stash/dsh-autosuggest": patch
---

## 修复新版 DSH 读取历史 Prompt 失败的问题

Prompt 回溯和 Prompt 自动补全适配新版 DSH 的会话查询和缓存接口。旧版 DSH 未提供最近输入时间时，插件会根据日志位置刷新当前会话的历史。
