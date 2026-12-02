/**
 * Pedido cancelado e reaberto volta a baixar o estoque, e um 2º cancelamento devolve de novo.
 *   node scripts/test-estoque-reabrir-pedido.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const { api, stop } = await startTestServer();
const estoque = async (id) => (await api('/api/catalog/v3/products')).json.products.find((p) => p.id === id).stock;
const mover = (id, op_stage) => api(`/api/orders/${id}`, { method: 'PATCH', body: { op_stage } });

try {
  const prod = (await api('/api/catalog/v3/products', {
    method: 'POST',
    body: { name: 'Bolo de pote', item_type: 'physical', category: 'Doces', price: 15, cost: 5, unit: 'un', stock: 10, min_stock: 1 },
  })).json.product;
  const pedido = (await api('/api/orders', { method: 'POST', body: { customer_name: 'Ana', product_id: prod.id, quantity: 2 } })).json.order;

  await mover(pedido.id, 'preparo');
  assert.equal(await estoque(prod.id), 8, 'em preparo: baixa 2');
  await mover(pedido.id, 'cancelado');
  assert.equal(await estoque(prod.id), 10, 'cancelado: devolve 2');
  await mover(pedido.id, 'preparo');
  assert.equal(await estoque(prod.id), 8, 'reaberto: baixa de novo');
  await mover(pedido.id, 'cancelado');
  assert.equal(await estoque(prod.id), 10, '2º cancelamento: devolve de novo');

  console.log('✅ Reabrir pedido cancelado volta a mexer no estoque.');
} finally {
  stop();
}
