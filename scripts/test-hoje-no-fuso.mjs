/**
 * "Hoje" é o dia no fuso da operação, não o dia em UTC.
 * Às 23:30 de Brasília (02:30Z do dia seguinte), conta que vence hoje não está atrasada.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-hoje-no-fuso.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

// Relógio parado em 02/12/2026 23:30 em Brasília (= 03/12 02:30 UTC).
const RealDate = Date;
const fixed = RealDate.parse('2026-12-03T02:30:00Z');
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : [fixed]));
  }
  static now() {
    return fixed;
  }
};

const { localDate } = await import('../server/db.mjs');
const { createFinancialEntry, computeFinancialOverview } = await import('../server/finance-v3.mjs');

assert.equal(localDate(), '2026-12-02', 'hoje em Brasília ainda é 02/12');

const out = createFinancialEntry({ entry_type: 'income', title: 'Mensalidade', amount: 100, due_date: '2026-12-02' });
assert.equal(out.entries[0].status, 'pending', 'vence hoje: pendente, não atrasada');

const overview = computeFinancialOverview({ days: 30 });
assert.equal(overview.summary.arOverdueBrl, 0, 'nada atrasado no resumo');

console.log('✅ "Hoje" segue o fuso da operação.');
