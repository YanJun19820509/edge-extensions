/** MCP 工具成功结果：内容为 JSON 文本，便于 Trae 直接展示 */
export function toolSuccess(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  };
}

/** MCP 工具失败结果：isError + 分类码、原始状态、建议与重试次数 */
export function toolFailure(error) {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error }, null, 2) }],
  };
}
