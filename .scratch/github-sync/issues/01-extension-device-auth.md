# 01: 扩展转正：设备授权与 token 持久化

**What to build:** 把一个可安装的正式插件交到用户手里，用户能完成 GitHub 设备授权，页面显示当前登录账号与 token 状态；关闭页面或重启浏览器后 token 仍在，不需要重复登录。授权失败时能区分设备码过期、用户拒绝、未启用 Device Flow、client_id 错误四种情况并给出下一步提示。

**Blocked by:** None (can start immediately)

**Status:** done

- [x] 插件以 MV3 形式安装后，点击图标能打开授权页面
- [x] 输入 client_id 后发起设备授权，页面显示设备码与授权入口，用户确认后自动完成授权
- [x] 轮询换取 token 时使用真实退避：收到 `slow_down` 后下一轮实际延后，不再固定间隔硬轮询
- [x] token 持久化，页面重开后自动加载并显示已登录账号
- [x] 授权失败按 `expired_token`、`access_denied`、`device_flow_disabled`、`incorrect_client_credentials` 分别给出可读提示
- [x] 页面与日志中不出现完整 token
- [x] 提供清除 token 的操作，清除后页面回到未登录状态

## Comments

- 正式插件位于 `plugins/github-sync/`：`background.js` 打开授权页，`auth.html`/`auth.js` 负责 UI 与状态，`js/device-flow.js` 负责设备码申请与链式退避轮询。验证 demo `plugins/github-sync-demo/` 保留未动。
