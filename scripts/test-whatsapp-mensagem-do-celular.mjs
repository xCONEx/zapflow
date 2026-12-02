/**
 * Resposta que o atendente manda pelo celular entra na conversa como "human", uma vez só,
 * só para quem já é contato, e pausa a IA no contato.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-whatsapp-mensagem-do-celular.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db } = await import('../server/db.mjs');
const { recordOutgoingFromPhone } = await import('../server/inbound.mjs');
const conversa = (phone) =>
  db.prepare('SELECT m.sender, m.agent_name, m.body FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE c.phone = ? ORDER BY m.rowid').all(phone);

// Conversa pessoal (número que não é contato do CRM) não vira lead.
assert.deepEqual(recordOutgoingFromPhone({ phone: '5566900000099', text: 'Oi mãe', waId: 'wamid.PESSOAL' }), { ignored: true });
assert.equal(db.prepare('SELECT COUNT(*) AS c FROM contacts WHERE phone = ?').get('5566900000099').c, 0, 'conversa pessoal não cria contato');

const { handleInboundMessage } = await import('../server/inbound.mjs');
await handleInboundMessage({ phone: '5566900000020', name: 'Cliente', text: 'Oi, quando sai meu pedido?', waId: 'wamid.IN1', send: async () => ({ sent: true }) });

const out = recordOutgoingFromPhone({ phone: '+55 66 90000-0020', text: 'Bom dia! Seu pedido sai às 15h.', waId: 'wamid.CEL1' });
assert.ok(out?.messageId);
recordOutgoingFromPhone({ phone: '+55 66 90000-0020', text: 'Bom dia! Seu pedido sai às 15h.', waId: 'wamid.CEL1' });

const msgs = conversa('5566900000020').filter((m) => m.agent_name === 'Celular');
assert.equal(msgs.length, 1, 'salva uma vez, mesmo entregue duas vezes');
assert.equal(msgs[0].sender, 'human');
const pausada = db.prepare('SELECT ai_paused_until FROM contacts WHERE phone = ?').get('5566900000020').ai_paused_until;
assert.ok(pausada && Date.parse(pausada) > Date.now(), 'responder pelo celular pausa a IA no contato');

console.log('✅ Mensagem enviada pelo celular entra na conversa.');
