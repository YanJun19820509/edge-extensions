# 02: MCP 骨架、配对连接与 check_status

**What to build:** Trae 能连上本地 MCP 进程并看到 `check_status` 工具；扩展与本地进程通过配对 token 建立连接，未配对或在无扩展可用的状态下调用会被明确拒绝。`check_status` 对给定路径返回本地 sha、远端 sha、是否一致、远端是否领先。这张票同时建立测试基建：Node 内建测试运行器、内存版 GitHub 假实现、假扩展传输。

**Blocked by:** 01

**Status:** done

- [x] 本地 MCP 进程可通过 stdio 被 Trae 连接并列出 `check_status`
- [x] 扩展能主动连上本地进程；使用错误的配对 token 时连接被拒绝并给出可读错误
- [x] 未启动扩展或配对未建立时调用工具，立即返回明确错误而不是挂起等待
- [x] `check_status` 对存在的远端文件返回本地 sha、远端 sha、是否一致、远端是否领先
- [x] 约定 1MB 以内的文本文件以内容比对结果为准，大小不同的结论正确
- [x] 测试基建建立：可用 `node:test` 运行，内存版 GitHub 假实现可预设远端 sha 与注入失败，假扩展传输可替代 WebSocket

## Comments

- MCP 进程按 spec 放在仓库外的独立目录 `G:\work\github-sync-mcp`（不使用本仓库 workspaces，不随本仓库提交）：`src/server.js` 起 stdio MCP 与 `ws://127.0.0.1:8765`，配对 token 首次启动生成并写入该目录 `config.json`，启动时打印到 stderr。
- 配对判定：连接后 5 秒内必须发 `{type:'pair', token}`；不一致时回 `{type:'pair_error', code:'invalid_token', message:'配对 token 不正确'}` 并断开。
- `remoteAhead` 的语义：远端存在且远端 sha 与本地 sha 不同（即远端有本地没有的版本）；远端不存在或内容一致时为 `false`。
- 扩展侧：`js/link-client.js` 负责配对、指数退避重连与请求路由，`js/github-api.js` 用浏览器网络栈查 Contents API sha；授权页新增「本地 MCP 连接」区，显示连接状态。
- 测试：`npm test`（`node --test "test/*.test.js"`）共 12 个用例，覆盖 sha 比对、大小不同、未连接立即报错、配对拒绝、请求-响应回路、tools/list 与 tools/call。
