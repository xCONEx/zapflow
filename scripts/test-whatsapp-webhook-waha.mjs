/**
 * Mensagem recebida pelo webhook do WAHA (formato { event, session, payload }) entra na conversa.
 *   node scripts/test-whatsapp-webhook-waha.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const { api, stop } = await startTestServer();
// Se o webhook exigir token (Conexões → WhatsApp), usa o dele; senão, segue sem.
const info = await api('/api/whatsapp/webhook-info');
const query = info.status === 200 && info.json?.token ? `?token=${info.json.token}` : '';
const webhook = (payload, event = 'message') =>
  api(`/api/whatsapp/webhook${query}`, { method: 'POST', body: { event, session: 'default', engine: 'GOWS', payload } });
const contato = async (phone) => (await api('/api/bootstrap')).json.contacts.find((c) => c.phone === phone);

try {
  const r = await webhook({ id: 'false_5566900000030@c.us_AAA', from: '5566900000030@c.us', fromMe: false, body: 'Oi, vocês entregam hoje?', _data: { notifyName: 'Gabi' } });
  assert.equal(r.status, 200);
  const gabi = await contato('5566900000030');
  assert.ok(gabi, 'o contato foi criado a partir do payload do WAHA');
  assert.equal(gabi.name, 'Gabi');

  await webhook({ id: 'true_5566900000031@c.us_BBB', from: '5566900000031@c.us', fromMe: true, body: 'mensagem nossa' });
  await webhook({ id: 'false_120363@g.us_CCC', from: '120363000000000000@g.us', fromMe: false, body: 'mensagem de grupo' });
  await webhook({ id: 'x', from: '5566900000032@c.us', fromMe: false, body: 'status' }, 'session.status');
  for (const phone of ['5566900000031', '120363000000000000', '5566900000032']) {
    assert.equal(await contato(phone), undefined, `não cria contato para ${phone}`);
  }

  console.log('✅ Webhook do WAHA funcionando.');
} finally {
  stop();
}
