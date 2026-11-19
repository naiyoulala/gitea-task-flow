export function clientConfig(format: 'codex' | 'json', endpoint: string, secret: string) {
  if (format === 'codex') {
    return [
      '[mcp_servers.gitea-task-flow]',
      'url = ' + JSON.stringify(endpoint),
      'http_headers = { Authorization = ' + JSON.stringify('Bearer ' + secret) + ' }'
    ].join('\n') + '\n'
  }
  return JSON.stringify({ mcpServers: { 'gitea-task-flow': {
    type: 'http', url: endpoint, headers: { Authorization: 'Bearer ' + secret }
  } } }, null, 2)
}
