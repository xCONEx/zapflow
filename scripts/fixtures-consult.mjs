// Dados de exemplo exigidos pelos testes da Consulta. Só em banco de memória.
import assert from 'node:assert/strict';
import { db } from '../server/db.mjs';

assert.equal(process.env.NODE_ENV, 'test', 'rode com NODE_ENV=test');
assert.equal(process.env.ZAPFLOW_TEST_MEMORY, '1', 'rode com ZAPFLOW_TEST_MEMORY=1');

const now = new Date().toISOString();
db.prepare(
  "INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, last_message_at, created_at) VALUES ('cnt_fernanda', 'Fernanda Alves', '5500000000100', 'proposta', 'agencia', 3150, '{}', ?, ?)"
).run(now, now);
db.prepare(
  "INSERT INTO messages (id, contact_id, sender, agent_name, body, created_at) VALUES ('msg_fernanda', 'cnt_fernanda', 'client', NULL, 'Achei o preço caro, vou pensar', ?)"
).run(now);
