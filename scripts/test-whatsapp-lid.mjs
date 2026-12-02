/**
 * Contato que chegou por conversa @lid (sem o número real) recebe a resposta no JID @lid,
 * não em "<dígitos do LID>@s.whatsapp.net".
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-whatsapp-lid.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { jidForPhone, rememberJid } = await import('../server/baileys.mjs');

assert.equal(jidForPhone('5566900000040'), '5566900000040@s.whatsapp.net', 'número normal: JID de telefone');
assert.equal(jidForPhone('+55 (66) 90000-0040'), '5566900000040@s.whatsapp.net', 'aceita número formatado');

rememberJid('123456789012345', '123456789012345@lid');
assert.equal(jidForPhone('123456789012345'), '123456789012345@lid', 'contato @lid: responde no JID @lid');

console.log('✅ Resposta para contato @lid vai para o JID certo.');
