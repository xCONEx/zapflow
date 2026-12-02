/**
 * A mesma mensagem do WhatsApp (mesmo id) entregue duas vezes é salva e respondida uma vez só.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-whatsapp-mensagem-repetida.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db, setSetting } = await import('../server/db.mjs');
const { handleInboundMessage } = await import('../server/inbound.mjs');

setSetting('ai_config', { provider: 'openai', apiKey: '', autoReply: false }); // só as regras, sem IA
const enviados = [];
const msg = { phone: '5566900000004', name: 'Duda', text: 'oi, tudo bem?', waId: 'wamid.ABC123', send: async (t) => enviados.push(t) };

await handleInboundMessage(msg);
const segunda = await handleInboundMessage(msg);

assert.equal(segunda?.duplicate, true, 'a segunda entrega é marcada como repetida');
const salvas = db.prepare("SELECT COUNT(*) AS c FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE c.phone = ? AND m.sender = 'client'").get('5566900000004').c;
assert.equal(salvas, 1, 'a mensagem do cliente é salva uma vez');
assert.equal(enviados.length, 1, 'a resposta automática sai uma vez');

await handleInboundMessage({ ...msg, waId: 'wamid.OUTRA', text: 'e o preço?' });
assert.equal(db.prepare("SELECT COUNT(*) AS c FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE c.phone = ? AND m.sender = 'client'").get('5566900000004').c, 2, 'mensagem nova continua entrando');

console.log('✅ Mensagem repetida é ignorada.');
