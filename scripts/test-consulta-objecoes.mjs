/**
 * A Consulta lista as objeções dos clientes (preço, "depois", concorrente, dúvida) sem quebrar.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-consulta-objecoes.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db, uid } = await import('../server/db.mjs');
const { objectionStats } = await import('../server/intel/crm360.mjs');

const contactId = uid('cnt');
const now = new Date().toISOString();
db.prepare("INSERT INTO contacts (id, name, phone, created_at) VALUES (?, 'Rafa', '5566900000003', ?)").run(contactId, now);
for (const body of ['achei caro demais', 'vou pensar e te falo depois']) {
  db.prepare("INSERT INTO messages (id, contact_id, sender, body, created_at) VALUES (?, ?, 'client', ?, ?)").run(uid('msg'), contactId, body, now);
}

const out = objectionStats();
const porChave = Object.fromEntries(out.ranked.map((r) => [r.key, r.count]));
assert.ok(porChave.preco >= 1, 'objeção de preço encontrada');
assert.ok(porChave.depois >= 1, 'objeção "depois" encontrada');
assert.deepEqual(Object.keys(porChave).sort(), ['concorrente', 'depois', 'duvida', 'preco'], 'só as 4 categorias');

console.log('✅ Objeções da Consulta funcionando.');
