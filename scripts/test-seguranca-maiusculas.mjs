/**
 * O Express casa rotas sem diferenciar maiúsculas. O filtro de login precisa fazer o mesmo:
 * /API/bootstrap não pode responder sem sessão.
 *   node scripts/test-seguranca-maiusculas.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const { base, stop } = await startTestServer();
try {
  for (const p of ['/api/bootstrap', '/API/bootstrap', '/Api/Bootstrap', '/api/CONTACTS', '/aPi/whatsapp/webhook-info']) {
    assert.equal((await fetch(base + p)).status, 401, `${p} precisa de login`);
  }
  assert.equal((await fetch(base + '/API/health')).status, 200, 'rota pública continua pública');
  console.log('✅ Rotas da API exigem login com qualquer combinação de maiúsculas.');
} finally {
  stop();
}
