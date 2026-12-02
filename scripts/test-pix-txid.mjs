/**
 * Cada cobrança Pix sai com um txid (campo 62-05) diferente, e ele é devolvido para ser salvo.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-pix-txid.mjs
 */
import assert from 'node:assert/strict';
import { generatePixCharge } from '../server/pix.mjs';

const args = { key: 'contato@empresa.com', merchantName: 'Loja', city: 'Sinop', amount: 10 };
const a = await generatePixCharge(args);
const b = await generatePixCharge(args);

assert.ok(a.txid && b.txid, 'a função devolve o txid usado');
assert.notEqual(a.txid, b.txid, 'duas cobranças não podem ter o mesmo txid');
assert.match(a.txid, /^[A-Za-z0-9]{1,25}$/, 'txid alfanumérico de até 25 caracteres (regra do BR Code)');
assert.ok(a.brCode.includes(`05${String(a.txid.length).padStart(2, '0')}${a.txid}`), 'o txid está no BR Code');

const own = await generatePixCharge({ ...args, txid: 'pixc_ab12' });
assert.equal(own.txid, 'pixcab12', 'txid informado é usado, só com caracteres permitidos');

console.log('✅ txid único por cobrança Pix.');
