/**
 * Chave Pix digitada com máscara vira o formato que o BR Code exige.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-pix-chave.mjs
 */
import assert from 'node:assert/strict';
import { generatePixCharge, normalizePixKey } from '../server/pix.mjs';

const casos = [
  ['529.982.247-25', '52998224725'], // CPF válido
  ['111.111.111-11', '+5511111111111'], // dígitos repetidos não é CPF válido
  ['12.345.678/0001-95', '12345678000195'], // CNPJ
  ['(66) 99999-1234', '+5566999991234'], // celular sem +55
  ['+55 (66) 99999-1234', '+5566999991234'],
  ['55 66 99999-1234', '+5566999991234'],
  ['  Contato@Empresa.com ', 'contato@empresa.com'],
  ['123E4567-E89B-12D3-A456-426614174000', '123e4567-e89b-12d3-a456-426614174000'], // chave aleatória
];
for (const [entrada, esperado] of casos) assert.equal(normalizePixKey(entrada), esperado, entrada);

const pix = await generatePixCharge({ key: '529.982.247-25', merchantName: 'Loja', city: 'Sinop', amount: 10 });
assert.ok(pix.brCode.includes('011152998224725'), 'o BR Code leva o CPF só com números');

console.log('✅ Chave Pix normalizada.');
