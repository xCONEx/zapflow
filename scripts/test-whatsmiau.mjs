/**
 * WhatsMiau Cloud: o webhook (envelope messages.upsert) entra como atendimento e o envio sai pela
 * API deles (POST /message/sendText/:instancia, header apikey).
 *   node scripts/test-whatsmiau.mjs
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const recebidos = [];
const miau = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    recebidos.push({ url: req.url, apikey: req.headers.apikey, body: JSON.parse(body || '{}') });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ key: { id: 'MIAU123' } }));
  });
}).listen(0, '127.0.0.1');
await new Promise((r) => miau.once('listening', r));

const { api, base, stop } = await startTestServer();
try {
  const grupos = (await api('/api/system/connections')).json.groups;
  const provedor = grupos.find((g) => g.id === 'whatsapp').provedores.find((p) => p.id === 'whatsmiau');
  assert.ok(provedor?.riscoBan, 'WhatsMiau aparece como não oficial');

  const salvo = await api('/api/system/connections/whatsapp/whatsmiau', {
    method: 'POST',
    body: { fields: { url: `http://127.0.0.1:${miau.address().port}/v2`, apiKey: 'chave-miau', instancia: 'Marketing01' } },
  });
  assert.equal(salvo.json.ok, true, salvo.text);

  const { token } = (await api('/api/whatsapp/webhook-info')).json;
  const cfg = (await api('/api/settings/auto-reply')).json;
  await api('/api/settings/auto-reply', { method: 'POST', body: { ...cfg, enabled: false, aiFallback: false } });

  const envio = (body) => fetch(`${base}/api/whatsapp/webhook?token=${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const evento = (jid, extra = {}) => ({
    event: 'messages.upsert', instance: 'Marketing01', date_time: '2026-03-30T14:32:00Z',
    data: { key: { remoteJid: jid, fromMe: false, id: 'MIAU-' + jid }, pushName: 'Maria Silva', status: 'received', message: { conversation: 'Olá! Quero um orçamento.' }, messageType: 'conversation', ...extra },
  });

  assert.equal((await envio(evento('5511999990000@s.whatsapp.net'))).status, 200);
  await envio(evento('120363000000009999@g.us'));
  const contatos = (await api('/api/contacts')).json;
  const maria = contatos.find((c) => c.phone === '5511999990000');
  assert.ok(maria, 'mensagem do WhatsMiau vira contato');
  assert.equal(maria.name, 'Maria Silva', 'nome vem de data.pushName');
  assert.equal(contatos.find((c) => c.phone === '120363000000009999'), undefined, 'grupo ignorado');
  assert.equal((await fetch(`${base}/api/whatsapp/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(evento('5511999990001@s.whatsapp.net')) })).status, 401, 'sem token é recusado');

  const resp = await api(`/api/contacts/${maria.id}/send`, { method: 'POST', body: { text: 'Já te mando o valor!', mode: 'human' } });
  assert.equal(resp.json.sent, true, resp.text);
  const chamada = recebidos.find((r) => r.url === '/v2/message/sendText/Marketing01');
  assert.ok(chamada, 'enviou para /message/sendText/<instância>');
  assert.equal(chamada.apikey, 'chave-miau');
  assert.deepEqual({ number: chamada.body.number, text: chamada.body.text }, { number: '5511999990000', text: 'Já te mando o valor!' });
  console.log('✅ WhatsMiau: recebe pelo webhook e envia pela API.');
} finally {
  stop();
  miau.close();
}
