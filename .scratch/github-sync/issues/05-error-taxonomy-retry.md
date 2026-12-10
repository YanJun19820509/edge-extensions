# 05: 错误分类与网络重试

**What to build:** 同步链路上的失败能被分成两类并给出可读结果：可重试的网络层失败与 5xx 自动重试最多两次并退避；不可重试的 401、403、404、409/422 直接返回分类、原始 HTTP 状态、GitHub 返回的说明与下一步建议。用户不需要看原始 JSON 就能知道该重新授权、找权限，还是检查仓库与分支。

**Blocked by:** 03

**Status:** done

- [x] 网络层失败（例如 `Failed to fetch`）自动重试，最多两次，重试间隔递增
- [x] 5xx 响应按可重试处理，重试耗尽后返回明确失败结果
- [x] 401 返回"需要重新授权"的分类与建议
- [x] 403 返回"权限不足"的分类与建议
- [x] 404 返回"仓库、分支或路径不存在"的分类与建议
- [x] 409/422 返回"冲突或校验失败"的分类，并保留 GitHub 的原始 message
- [x] 不可重试的错误不产生多余请求
- [x] 重试过程中不重复产生远端提交

## Comments

- 重试与分类放在 MCP 侧（`src/remote-call.js`、`src/classify-error.js`），因为测试以工具调用为输入、以可观察结果为断言对象；扩展只回传原始 `status`、`githubMessage`、`network` 与阶段 `stage`。
- 重试策略：网络层失败与 5xx 最多重试 2 次，间隔 500ms、1000ms（可注入 sleep 以便测试断言）。
- 防重复提交：扩展在 POST commits / PATCH refs 阶段把失败标记为 `stage: 'write'`，MCP 对 `write` 阶段一律不自动重试；提交前的请求标记 `stage: 'safe'`（含内容寻址的 blob/tree 创建），可安全重试而不产生重复提交。
- 404 判定：`check_status` 遇到单个路径 404 时，先用 `GET /git/ref/heads/{branch}` 确认仓库与分支存在，只有目标存在才把 404 视为文件缺失，避免仓库或分支写错被误报成「文件不存在」。
- 403 细分：响应头 `x-ratelimit-remaining: 0` 或状态 429 归为 `github_rate_limited`（限流），不会被误报成「权限不足」。
- 失败结果字段：`code`、`message`、`status`（原始 HTTP）、`githubMessage`（GitHub 原文）、`suggestion`（下一步建议）、`attempts`（实际尝试次数）。
- 分类：网络 → `network`；401/本地未授权 → `unauthorized`；403 → `github_forbidden`；404 → `github_not_found`；409 → `github_conflict`；422 → `github_validation`；5xx → `github_server_error`。
- 测试新增 13 个用例：重试两次后成功（含间隔断言）、重试耗尽、5xx 重试与耗尽、401/403/404/409/422 不重试且只发一次请求、403 限流分类、写入阶段网络失败与 5xx 均不重试、读阶段重试后仍只有一个提交。
