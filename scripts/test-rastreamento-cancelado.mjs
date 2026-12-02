/**
 * No rastreamento, pedido cancelado não conta como venda nem como receita.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-rastreamento-cancelado.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db, uid } = await import('../server/db.mjs');
const { registerTrackingRoutes } = await import('../server/tracking.mjs');

// Captura as rotas sem subir o Express.
const routes = {};
const fakeApp = Object.fromEntries(['get', 'post', 'patch', 'delete'].map((m) => [m, (p, h) => (routes[`${m.toUpperCase()} ${p}`] = h)]));
registerTrackingRoutes(fakeApp, {});
const overview = () => {
  let out;
  routes['GET /api/tracking/overview']({ query: { days: 30 } }, { json: (x) => (out = x) });
  return out;
};

const now = new Date().toISOString();
const lead = uid('cnt');
db.prepare(
  "INSERT INTO contacts (id, name, phone, stage, origin_source, origin_at, created_at) VALUES (?, 'Lead do anúncio', '5566900000001', 'proposta', 'instagram', ?, ?)"
).run(lead, now, now);
const base = overview().totals;

db.prepare(
  "INSERT INTO orders (id, contact_id, customer_name, item_name, quantity, total_amount, op_stage, created_at) VALUES (?, ?, 'Lead do anúncio', 'Bolo', 1, 300, 'cancelado', ?)"
).run(uid('ord'), lead, now);
const depois = overview().totals;
assert.equal(depois.sales, base.sales, 'pedido cancelado não vira venda');
assert.equal(depois.revenue, base.revenue, 'pedido cancelado não soma receita');

db.prepare(
  "INSERT INTO orders (id, contact_id, customer_name, item_name, quantity, total_amount, op_stage, created_at) VALUES (?, ?, 'Lead do anúncio', 'Torta', 1, 120, 'entregue', ?)"
).run(uid('ord'), lead, now);
const comVenda = overview().totals;
assert.equal(comVenda.sales, base.sales + 1, 'pedido válido conta como venda');
assert.equal(comVenda.revenue, base.revenue + 120, 'só o pedido válido soma receita');

console.log('✅ Rastreamento ignora pedido cancelado.');
