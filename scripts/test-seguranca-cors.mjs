/**
 * Outra origem (mesmo em localhost ou na rede local) não lê a API nem faz POST com a sessão do admin.
 *   node scripts/test-seguranca-cors.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const { api, base, stop } = await startTestServer();
try {
  for (const origem of ['http://localhost:9999', 'http://192.168.0.50:3000', 'http://127.0.0.1:8080']) {
    const r = await api('/api/bootstrap', { headers: { Origin: origem } });
    assert.equal(r.status, 200);
    const leitura = await fetch(`${base}/api/bootstrap`, { headers: { Origin: origem } });
    assert.equal(leitura.headers.get('access-control-allow-origin'), null, `${origem} não recebe permissão de CORS`);
    const post = await api('/api/contacts', { method: 'POST', headers: { Origin: origem }, body: { name: 'X', phone: '5566900000099' } });
    assert.equal(post.status, 403, `POST com sessão vindo de ${origem} é bloqueado (CSRF)`);
  }
  const mesma = await api('/api/contacts', { method: 'POST', body: { name: 'Ok', phone: '5566900000098' } });
  assert.equal(mesma.status, 200, 'a própria interface continua funcionando');
  console.log('✅ CORS e CSRF só para a própria origem.');
} finally {
  stop();
}
