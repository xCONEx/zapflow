/**
 * Webhook do WhatsApp: sem o token (ou sem a assinatura da Meta) a mensagem é recusada e nada é respondido.
 *   node scripts/test-seguranca-webhook.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const { api, base, stop } = await startTestServer();
const post = (query, body, headers = {}) =>
  fetch(`${base}/api/whatsapp/webhook${query}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const contato = async (phone) => (await api('/api/bootstrap')).json.contacts.find((c) => c.phone === phone);

try {
  const falsa = { phone: '5500000000001', body: 'mensagem falsa', pushName: 'Atacante' };
  assert.equal((await post('', falsa)).status, 401, 'sem token: recusado');
  assert.equal((await post('?token=zwh_errado', falsa)).status, 401, 'token errado: recusado');
  assert.equal(await contato('5500000000001'), undefined, 'nada foi salvo');

  const { token } = (await api('/api/whatsapp/webhook-info')).json;
  assert.match(token, /^zwh_[0-9a-f]{40}$/);
  assert.equal((await fetch(`${base}/api/whatsapp/webhook-info`)).status, 401, 'o token não é público');
  assert.equal((await post(`?token=${token}`, { phone: '5566900000080', body: 'oi', pushName: 'Real' })).status, 200);
  assert.ok(await contato('5566900000080'), 'com o token a mensagem entra');
  assert.equal((await post('', { phone: '5566900000081', body: 'oi' }, { 'X-ZapFlow-Token': token })).status, 200, 'token pelo header também vale');

  // Meta com App Secret: a assinatura sozinha basta.
  await api('/api/system/connections/whatsapp/meta', {
    method: 'POST',
    body: { fields: { phoneNumberId: '123', token: 'EAAteste', verifyToken: 'v', appSecret: 'segredo-do-app' }, activate: false },
  });
  const meta = { entry: [{ changes: [{ value: { contacts: [{ wa_id: '5566900000082', profile: { name: 'Meta' } }], messages: [{ id: 'wamid.M1', from: '5566900000082', text: { body: 'oi' } }] } }] }] };
  const raw = JSON.stringify(meta);
  const sig = 'sha256=' + crypto.createHmac('sha256', 'segredo-do-app').update(raw).digest('hex');
  const r = await fetch(`${base}/api/whatsapp/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body: raw });
  assert.equal(r.status, 200, 'assinatura da Meta válida, sem token: aceito');
  assert.equal((await post('', meta)).status, 401, 'payload da Meta sem assinatura e sem token: recusado');

  console.log('✅ Webhook exige token ou assinatura da Meta.');
} finally {
  stop();
}
