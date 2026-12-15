# MCP 由本地进程承载，扩展只做执行器

Trae 只能连接 stdio 或 HTTP 型 MCP，而浏览器扩展无法监听端口；读写本地文件、执行 `git fetch` 也必须在扩展之外完成。因此 MCP 工具由本地 Node 进程提供并负责文件与 git 操作，扩展只作为携带浏览器网络栈与用户身份的 HTTP 执行器，两者通过本机 WebSocket 连接并使用配对 token 确认身份。

## Considered Options

- **扩展直接提供 MCP**：扩展不能监听端口，不可行
- **Native Messaging 桥接**：可行，但需要安装宿主清单与注册表项，MVP 阶段不采用
- **本地进程承担全部逻辑（不经扩展）**：请求从本地网络栈发出，会被端点安全系统拦截

## Consequences

- 使用时必须有一个本地进程常驻，Trae 的 MCP 配置指向它
- OAuth token 与配对 token 都需要持久化，泄露面限于本机
