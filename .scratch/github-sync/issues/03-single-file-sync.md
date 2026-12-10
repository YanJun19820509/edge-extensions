# 03: 单文件同步闭环（乐观锁 + 原子提交 + git fetch）

**What to build:** Trae 调 `sync_files` 时，能把单个本地文件写入远端仓库指定分支：远端不存在则创建、存在则覆盖；预期 sha 与远端不一致时判定冲突、拒绝写入并返回双方 sha；写入成功后返回远端提交 sha，并触发一次 `git fetch`，本地工作区与当前分支保持不变。调用参数包含 owner、repo、branch（默认 main）、路径与提交信息。

**Blocked by:** 02

**Status:** done

- [x] 远端不存在该路径时创建文件，远端内容与本地一致
- [x] 远端已有该路径时覆盖，且返回新的提交 sha
- [x] 未提供预期 sha 时不阻断写入；提供了预期 sha 且与远端不一致时拒绝写入并返回冲突结果
- [x] 冲突时不产生任何远端提交
- [x] 提交信息按调用方提供的内容写入远端提交
- [x] 同步成功后触发一次 `git fetch`，工作区文件与当前分支均未被改动
- [x] 测试以工具调用为输入断言：发出的请求方法、路径与关键字段，返回结果结构，以及 `git fetch` 是否被调用

## Comments

- MCP 侧 `sync_files` 入参按本票为单文件：`owner`、`repo`、`branch`、`path`、`message`、可选 `expectedSha`；本地内容由 MCP 进程读取并转 base64，经扩展写入。票 04 再扩展为 `files` 列表。
- 流程：读本地文件算 blob sha → 经扩展 `check_status` 查远端 sha → 有 `expectedSha` 时比对，不一致直接返回 `status: conflict`（不发写入请求、不 git fetch）→ 扩展写入前再用 `baseSha` 复核一次远端 sha（关闭检查与写入之间的窗口），随后走 Git Data API（GET ref → GET contents 复核 → GET head commit → POST blobs → POST trees → POST commits → PATCH refs）产生一个提交 → MCP 执行 `git fetch`。
- `git fetch` 失败不回滚已写入的提交，作为结果字段 `gitFetch: { ok, message }` 返回，避免误报同步失败。
- 测试用内存版 GitHub 记录扩展侧 HTTP 请求序列与提交状态，注入的 `runGitFetch` 断言只调用一次且参数为仓库根目录。
