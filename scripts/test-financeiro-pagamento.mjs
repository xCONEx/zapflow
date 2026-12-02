/**
 * Pagamento não pode passar do saldo em aberto, nem em lançamento já quitado.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-financeiro-pagamento.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { createFinancialEntry, registerEntryPayment } = await import('../server/finance-v3.mjs');

const entry = createFinancialEntry({ entry_type: 'income', title: 'Serviço', amount: 100 }).entries[0];

registerEntryPayment(entry.id, { amount: 100 });
assert.throws(() => registerEntryPayment(entry.id, { amount: 100 }), /já está quitado/, 'segundo pagamento do mesmo título');
assert.throws(() => registerEntryPayment(entry.id, {}), /já está quitado/, 'pagamento sem valor em título quitado');

const other = createFinancialEntry({ entry_type: 'income', title: 'Outro serviço', amount: 100 }).entries[0];
assert.throws(() => registerEntryPayment(other.id, { amount: 150 }), /excede o saldo/, 'pagamento maior que o saldo');
assert.throws(() => registerEntryPayment(other.id, { amount_cents: 'abc' }), /maior que zero/, 'valor que não é número');
const partial = registerEntryPayment(other.id, { amount: 40 });
assert.ok(partial, 'pagamento parcial continua funcionando');

console.log('✅ Pagamento limitado ao saldo em aberto.');
