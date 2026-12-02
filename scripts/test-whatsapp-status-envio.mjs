/**
 * Resposta automática que não sai pelo WhatsApp fica marcada como "não enviada" (sem ✓ falso).
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-whatsapp-status-envio.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db, setSetting } = await import('../server/db.mjs');
const { handleInboundMessage } = await import('../server/inbound.mjs');
setSetting('ai_config', { provider: 'openai', apiKey: '', autoReply: false });

const ultimaResposta = (phone) =>
  JSON.parse(
    db.prepare("SELECT m.meta_json FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE c.phone = ? AND m.sender = 'ai' ORDER BY m.rowid DESC LIMIT 1").get(phone).meta_json
  );

await handleInboundMessage({ phone: '5566900000010', name: 'Leo', text: 'oi', send: async () => ({ sent: false, reason: 'WhatsApp não conectado.' }) });
let meta = ultimaResposta('5566900000010');
assert.equal(meta.sent, false, 'falha do provedor fica registrada');
assert.equal(meta.reason, 'WhatsApp não conectado.');

await handleInboundMessage({ phone: '5566900000011', name: 'Mia', text: 'oi', send: async () => { throw new Error('socket fechado'); } });
meta = ultimaResposta('5566900000011');
assert.equal(meta.sent, false, 'exceção no envio também fica registrada');

await handleInboundMessage({ phone: '5566900000012', name: 'Nina', text: 'oi', send: async () => ({ sentViaWhatsApp: true }) });
assert.equal(ultimaResposta('5566900000012').sent, true, 'envio que deu certo fica como enviado');

console.log('✅ Status de envio gravado nas respostas automáticas.');
