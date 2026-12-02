/**
 * O token do MCP (e as chaves zf_) não dão acesso ao painel: só servem no /mcp e na API /api/v1.
 *   node scripts/test-seguranca-token-escopo.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const { api, base, stop } = await startTestServer();
try {
  const token = (await api('/api/mcp/info')).json.token;
  assert.ok(token, 'o admin vê o token do MCP');
  const comToken = (path, method = 'GET') => fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${token}` } });

  for (const path of ['/api/system/connections', '/api/mcp/info', '/api/bootstrap']) {
    assert.equal((await comToken(path)).status, 401, `${path} não aceita o token do MCP`);
  }
  assert.equal((await comToken('/api/mcp/rotate-token', 'POST')).status, 401, 'o token não consegue se trocar sozinho');

  const mcp = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(mcp.status, 200, 'no /mcp o token continua valendo');

  console.log('✅ Token do MCP limitado ao MCP.');
} finally {
  stop();
}
