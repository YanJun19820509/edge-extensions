import { toErrorPayload } from './errors.js';
import { toolFailure } from './mcp-result.js';

const DEFAULT_PROTOCOL_VERSION = '2024-11-05';

function okResponse(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function errorResponse(id, code, message) {
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } };
}

/**
 * 最小 stdio MCP 实现：只覆盖 Trae 需要的 initialize / tools/list / tools/call / ping。
 * 通知类消息不产生响应；工具内部的失败以 isError 结果返回，而不是协议错误。
 */
export function createMcpHandler({ tools, context, serverVersion = '0.1.0' }) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') {
      return errorResponse(msg && msg.id, -32600, '无效请求');
    }

    const { id, method, params } = msg;

    switch (method) {
      case 'initialize':
        return okResponse(id, {
          protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'github-sync-mcp', version: serverVersion },
        });

      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;

      case 'ping':
        return okResponse(id, {});

      case 'tools/list':
        return okResponse(id, {
          tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        });

      case 'tools/call': {
        const tool = byName.get(params?.name);
        if (!tool) {
          return errorResponse(id, -32602, '未知工具：' + params?.name);
        }
        try {
          const result = await tool.run(params?.arguments || {}, context);
          return okResponse(id, result);
        } catch (err) {
          return okResponse(id, toolFailure(toErrorPayload(err)));
        }
      }

      default:
        return errorResponse(id, -32601, '不支持的方法：' + method);
    }
  }

  return { tools, handleMessage };
}
