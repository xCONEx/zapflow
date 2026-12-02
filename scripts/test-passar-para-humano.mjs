/**
 * Com a conversa pausada (atendente assumiu), regras e IA não respondem; ao devolver, voltam.
 * Enviar mensagem como atendente pela API pausa a conversa.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-passar-para-humano.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db, setSetting } = await import('../server/db.mjs');
const { handleInboundMessage, pauseAutomation, resumeAutomation, getAutoReplyConfig } = await import('../server/inbound.mjs');
setSetting('ai_config', { provider: 'openai', apiKey: '', autoReply: false });

assert.equal(getAutoReplyConfig().humanPauseHours, 12, 'padrão: pausa de 12 horas');

const enviados = [];
const send = async (t) => (enviados.push(t), { sent: true });
const phone = '5566900000050';
await handleInboundMessage({ phone, name: 'Teo', text: 'oi', send }); // boas-vindas
const contact = db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);
const antes = enviados.length;

pauseAutomation(contact.id, 2);
const r = await handleInboundMessage({ phone, name: 'Teo', text: 'qual o preço?', send });
assert.equal(r.paused, true);
assert.equal(enviados.length, antes, 'pausado: nada responde por cima do atendente');
assert.equal(db.prepare("SELECT COUNT(*) AS c FROM messages WHERE contact_id = ? AND sender = 'client'").get(contact.id).c, 2, 'a mensagem do cliente continua salva');

resumeAutomation(contact.id);
await handleInboundMessage({ phone, name: 'Teo', text: 'qual o preço?', send });
assert.equal(enviados.length, antes + 1, 'devolvido: a regra de palavra-chave volta a responder');

assert.equal(pauseAutomation(contact.id, 0), null, 'pausa de 0 horas não pausa');

console.log('✅ Passar para humano funcionando.');
