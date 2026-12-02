/**
 * Pedido não aceita valor negativo nem valor que não é número (criar e editar).
 *   node scripts/test-pedido-valor.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const { api, stop } = await startTestServer();
try {
  for (const total_amount of [-50, 'abc']) {
    const r = await api('/api/orders', { method: 'POST', body: { customer_name: 'Cliente', item_name: 'Bolo', total_amount } });
    assert.equal(r.status, 400, `criar pedido com ${JSON.stringify(total_amount)} deve dar 400`);
  }

  const ok = await api('/api/orders', { method: 'POST', body: { customer_name: 'Cliente', item_name: 'Bolo', total_amount: 80 } });
  assert.equal(ok.status, 200);
  const id = ok.json.order.id;

  for (const total_amount of [-1, 'abc']) {
    const r = await api(`/api/orders/${id}`, { method: 'PATCH', body: { total_amount } });
    assert.equal(r.status, 400, `editar pedido para ${JSON.stringify(total_amount)} deve dar 400`);
  }
  assert.equal((await api(`/api/orders/${id}`, { method: 'PATCH', body: { total_amount: 0 } })).status, 200, 'zero é permitido (brinde, troca)');

  console.log('✅ Pedido recusa valor negativo ou inválido.');
} finally {
  stop();
}
