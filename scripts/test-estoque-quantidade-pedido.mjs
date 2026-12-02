/**
 * Mudar a quantidade de um pedido acompanha a reserva/baixa de estoque.
 *   node scripts/test-estoque-quantidade-pedido.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const { api, stop } = await startTestServer();
const produto = async (id) => (await api('/api/catalog/v3/products')).json.products.find((p) => p.id === id);
const patch = (id, body) => api(`/api/orders/${id}`, { method: 'PATCH', body });

try {
  const prod = (await api('/api/catalog/v3/products', {
    method: 'POST',
    body: { name: 'Torta', item_type: 'physical', category: 'Doces', price: 40, cost: 15, unit: 'un', stock: 10, min_stock: 1 },
  })).json.product;

  // Recebido: reserva (ou baixa, conforme a configuração do catálogo)
  const pedido = (await api('/api/orders', { method: 'POST', body: { customer_name: 'Bia', product_id: prod.id, quantity: 3 } })).json.order;
  const antes = await produto(prod.id);
  const comprometido = (p) => Number(p.reserved_stock || 0) + (10 - Number(p.stock));
  assert.equal(comprometido(antes), 3, 'pedido de 3 compromete 3');

  assert.equal((await patch(pedido.id, { quantity: 6 })).status, 200);
  assert.equal(comprometido(await produto(prod.id)), 6, 'quantidade 6 compromete 6');

  // Em preparo (baixa), muda para 2
  await patch(pedido.id, { op_stage: 'preparo' });
  assert.equal((await produto(prod.id)).stock, 4, 'em preparo com 6: estoque 4');
  await patch(pedido.id, { quantity: 2 });
  assert.equal((await produto(prod.id)).stock, 8, 'quantidade 2: estoque 8');

  await patch(pedido.id, { op_stage: 'cancelado' });
  assert.equal((await produto(prod.id)).stock, 10, 'cancelado: estoque volta a 10');

  console.log('✅ Quantidade do pedido acompanha o estoque.');
} finally {
  stop();
}
