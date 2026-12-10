# 04: 多文件批量原子提交

**What to build:** 一次 `sync_files` 调用同步多个文件时，只产生一个远端提交，并为每个文件返回独立结果。原子语义：任一文件判定冲突或校验失败，整批都不写入，返回全部文件的明细（成功路径、冲突路径、跳过原因），远端不新增任何提交。

**Blocked by:** 03

**Status:** done

- [x] 一次调用同步多个文件时只会产生一个远端提交
- [x] 返回结果按文件列出处理结果与原因
- [x] 任一文件冲突时整批不写入，远端提交数不增加，结果中列出所有冲突文件及双方 sha
- [x] 一次调用中同时包含新增与覆盖文件时，提交后远端内容全部正确
- [x] 批量提交的提交信息按调用方提供的内容写入
- [x] 批量同步成功后触发一次 `git fetch`，且只触发一次

## Comments

- `sync_files` 入参由票 03 的单个 `path` 改为 `files: [{ path, expectedSha? }]`，重复路径直接判 `invalid_arguments`。
- 逐文件结果状态：`success`（含 commitSha）、`conflict`（含 localSha/remoteSha/expectedSha）、`skipped`（reason 为 `batch_conflict` 或 `batch_error`）、`error`（reason 为 `local_file_missing`）。
- 原子性由两步保证：MCP 先读全部本地文件、一次性查远端 sha，任一冲突或读取失败就不发写入请求；扩展收到 `files` 列表后逐文件复核 `baseSha`，不一致时返回 `{ status: 'conflict', conflicts }` 而不是提交，通过后才创建全部 blob、一个 tree、一个 commit，最后更新一次分支引用。
- 扩展侧票 03 已按 `files` 列表实现；本票把写入前复核的冲突改为结果返回（不再抛错），使检查后远端变化的竞态也能给出逐文件冲突明细。
- 测试覆盖：多文件只产生一个提交与一次 PATCH、tree 含全部文件项、新增+覆盖混合后远端内容正确、任一冲突整批不写入并列出双方 sha（含多个冲突文件）、检查后远端变化的竞态、本地缺失逐文件报错、重复路径拒绝、git fetch 只调用一次。
