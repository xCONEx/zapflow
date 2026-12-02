/**
 * Três mensagens seguidas do cliente geram uma resposta só da IA (depois que ele para de mandar).
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-ia-junta-mensagens.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db, setSetting } = await import('../server/db.mjs');
const { handleInboundMessage, saveAutoReplyConfig } = await import('../server/inbound.mjs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// IA ligada sem chave: responde com o texto padrão, sem chamar provedor nenhum.
setSetting('ai_config', { provider: 'openai', apiKey: '', autoReply: true });
saveAutoReplyConfig({ aiDebounceSec: 0.3, welcome: { enabled: false }, keywords: [] });

const respostasIa = [];
const send = async (t) => (respostasIa.push(t), { sent: true });
const phone = '5566900000060';
for (const text of ['oi', 'tudo bem?', 'quero saber o preço do bolo']) {
  await handleInboundMessage({ phone, name: 'Iris', text, send });
  await wait(50);
}
await wait(800);

const contact = db.prepare('SELECT id FROM contacts WHERE phone = ?').get(phone);
const salvas = db.prepare("SELECT COUNT(*) AS c FROM messages WHERE contact_id = ? AND sender = 'ai'").get(contact.id).c;
assert.equal(respostasIa.length, 1, 'uma resposta enviada para as três mensagens');
assert.equal(salvas, 1, 'uma resposta da IA salva na conversa');

// Com 0, volta ao comportamento antigo: cada mensagem tem resposta.
saveAutoReplyConfig({ aiDebounceSec: 0 });
await handleInboundMessage({ phone, name: 'Iris', text: 'e para amanhã?', send });
await wait(200);
assert.equal(respostasIa.length, 2);

console.log('✅ IA junta mensagens seguidas.');
