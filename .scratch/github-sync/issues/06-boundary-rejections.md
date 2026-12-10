# 06: 边界拒绝：二进制、超限、删除与重命名

**What to build:** 同步前先做本地校验，把不该同步的输入挡在写入之前：内容含 NUL 字节按二进制拒绝，单文件超过 1MB 拒绝，删除与重命名的语义明确报不支持。这些拒绝都必须给出可读原因，且不产生任何远端写入。

**Blocked by:** 03

**Status:** done

- [x] 内容含 NUL 字节的文件被判定为二进制并拒绝同步
- [x] 单文件超过 1MB 时拒绝同步
- [x] 请求删除文件的语义时明确返回不支持
- [x] 请求重命名文件的语义时明确返回不支持
- [x] 以上任一拒绝发生时，远端不产生任何提交
- [x] 批量调用中只要有一个文件被拒绝，整批按原子语义不写入，并在结果中列出被拒绝的文件与原因

## Comments

- 校验顺序：删除/重命名意图 → 读取本地文件（NUL 与 1MB 判定）→ 远端 sha 预检 → 写入。所有拒绝都在任何远端交互之前返回，不调用 `check_status`，也不触发 `git fetch`。
- 删除与重命名通过 `files[].deleted: true` / `files[].renameTo` 表达，结果状态 `rejected`，原因码 `delete_not_supported`、`rename_not_supported`，并带中文 `message`。
- 二进制与超限原因码为 `binary_not_supported`、`file_too_large`；1MB 按字节数判断，正好 1MB 允许，超过 1MB 拒绝。超限先用 `stat` 判大小，不把整文件读入内存；目录、符号链接异常等归为 `local_unreadable`。
- 批量结果：顶层 `status: 'rejected'`，被拒文件逐条列出原因，其余文件标 `skipped` + `batch_rejected`；本地读取失败仍是 `error` + `local_file_missing`/`local_unreadable`，同一批里两类问题会分别标注。
- 本票未改扩展代码：校验在 MCP 侧完成，内容不会离开本机。
- 测试新增 6 个用例：NUL 拒绝、超限拒绝、正好 1MB 可同步、删除拒绝、重命名拒绝、批量混合拒绝且无远端请求。
