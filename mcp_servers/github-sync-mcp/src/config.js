/** WebSocket 服务端口；扩展侧固定连接 8765 */
export const WS_PORT = 8765;

/**
 * 与扩展约定的握手常量。
 * 扩展侧对应 plugins/github-sync/background.js 的 PAIR_TOKEN，两边必须一致。
 * 它只能挡住偶然连接与网页来源（配合 Origin 校验），无法防住能读代码的本机进程。
 */
export const PAIR_TOKEN = 'github-sync-extension-v1';
