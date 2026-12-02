/**
 * Fila de envio do WhatsApp: uma mensagem por vez, com intervalo entre elas, e uma falha não trava a fila.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-whatsapp-fila-envio.mjs
 */
import assert from 'node:assert/strict';
import { createSendQueue } from '../server/baileys.mjs';

const GAP = 120;
const enqueue = createSendQueue(() => GAP);
const inicio = [];
let emAndamento = 0;
const tarefa = (nome, falhar = false) => async () => {
  emAndamento += 1;
  assert.equal(emAndamento, 1, 'nunca duas mensagens saindo ao mesmo tempo');
  inicio.push([nome, Date.now()]);
  await new Promise((r) => setTimeout(r, 30));
  emAndamento -= 1;
  if (falhar) throw new Error('falhou');
  return nome;
};

const resultados = await Promise.allSettled([enqueue(tarefa('a')), enqueue(tarefa('b', true)), enqueue(tarefa('c'))]);
assert.deepEqual(inicio.map(([n]) => n), ['a', 'b', 'c'], 'ordem de chegada');
assert.equal(resultados[1].status, 'rejected', 'a falha volta para quem pediu o envio');
assert.equal(resultados[2].value, 'c', 'a fila continua depois de uma falha');
for (let i = 1; i < inicio.length; i += 1) {
  assert.ok(inicio[i][1] - inicio[i - 1][1] >= GAP, `intervalo entre ${inicio[i - 1][0]} e ${inicio[i][0]}`);
}

console.log('✅ Fila de envio em ordem e espaçada.');
