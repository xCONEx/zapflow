// Uso: NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-auth-case.mjs
import assert from 'node:assert/strict';

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.ZAPFLOW_TEST_MEMORY, '1');
process.env.PORT = '4996';
process.env.HOST = '127.0.0.1';

await import('../server/index.mjs');
await new Promise((r) => setTimeout(r, 300));

for (const path of ['/api/bootstrap', '/API/bootstrap', '/Api/bootstrap', '/API/mcp/info', '/aPi/mcp/info']) {
  const res = await fetch('http://127.0.0.1:4996' + path);
  assert.equal(res.status, 401, `${path} precisa exigir login`);
}
assert.equal((await fetch('http://127.0.0.1:4996/API/health')).status, 200, 'rota pública segue pública');

console.log('ok rotas da API exigem login com qualquer combinação de maiúsculas');
process.exit(0);
