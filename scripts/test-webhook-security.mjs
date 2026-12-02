// Uso: NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-webhook-security.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.ZAPFLOW_TEST_MEMORY, '1');
process.env.PORT = '4991';
delete process.env.HOST;

const { db, getSetting, setSetting } = await import('../server/db.mjs');
await import('../server/index.mjs');
const { getWebhookSecret } = await import('../server/webhook-security.mjs');

setSetting('ai_config', { ...getSetting('ai_config', {}), autoReply: false });
setSetting('garimpo_connections', {
  providers: { whatsapp: { meta: { appSecret: 'segredo-de-teste' } } },
  active: {},
});

function call(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: 4991, path, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const post = (path, payload, headers = {}) =>
  call(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload) });
const count = () => db.prepare("SELECT COUNT(*) AS c FROM messages WHERE sender = 'client'").get().c;
const sign = (payload) => 'sha256=' + crypto.createHmac('sha256', 'segredo-de-teste').update(JSON.stringify(payload)).digest('hex');
const URL_ = '/api/whatsapp/webhook';
await new Promise((r) => setTimeout(r, 300));
const start = count();

const generic = { phone: '5500000000001', body: 'oi', messageId: 'gen-1' };
assert.equal((await post(URL_, generic)).status, 401);
assert.equal((await post(`${URL_}?secret=errado`, generic)).status, 401);
const meta = { entry: [{ changes: [{ value: { messages: [{ id: 'wamid.1', from: '5500000000002', text: { body: 'olá' } }] } }] }] };
assert.equal((await post(URL_, meta)).status, 401);
assert.equal((await post(URL_, meta, { 'X-Hub-Signature-256': 'sha256=abc' })).status, 401);
assert.equal((await post(`${URL_}?secret=${getWebhookSecret()}`, meta)).status, 401, 'segredo genérico não vale para payload da Meta');
assert.equal(count(), start, 'pedido recusado não grava mensagem');
console.log('ok recusa pedidos sem autenticação');

assert.equal((await post(`${URL_}?secret=${getWebhookSecret()}`, generic)).status, 200);
assert.equal((await post(URL_, generic, { 'X-ZapFlow-Secret': getWebhookSecret() })).status, 200);
assert.equal((await post(URL_, meta, { 'X-Hub-Signature-256': sign(meta) })).status, 200);
assert.equal((await post(URL_, meta, { 'X-Hub-Signature-256': sign(meta) })).status, 200);
assert.equal(count(), start + 2, 'reenvio com o mesmo ID não duplica');
console.log('ok aceita pedidos autênticos sem duplicar');

const own = { data: { key: { id: 'own-1', fromMe: true, remoteJid: '5500000000003' }, message: { conversation: 'minha' } } };
assert.equal((await post(URL_, own, { 'X-ZapFlow-Secret': getWebhookSecret() })).status, 200);
assert.equal(count(), start + 2);
console.log('ok ignora mensagem enviada pelo próprio número');

const group = { data: { key: { id: 'grp-1', remoteJid: '1203630000@g.us' }, message: { conversation: 'no grupo' } } };
assert.equal((await post(URL_, group, { 'X-ZapFlow-Secret': getWebhookSecret() })).status, 200);
assert.equal(count(), start + 2);
console.log('ok ignora grupo');

let last = 0;
for (let i = 0; i < 25; i++) last = (await post(URL_, generic)).status;
assert.equal(last, 429);
assert.equal((await post(URL_, generic, { 'X-ZapFlow-Secret': getWebhookSecret() })).status, 200, 'legítimo segue passando');
console.log('ok limita tentativas recusadas');

const account = { name: 'Teste', email: 'teste@exemplo.com', password: 'Senha1234' };
assert.equal((await call('/api/auth/status')).json.needsSetupCode, false);
assert.equal((await call('/api/auth/status', { headers: { 'X-Forwarded-For': '203.0.113.9' } })).json.needsSetupCode, true);
assert.equal((await post('/api/auth/setup', account, { 'X-Forwarded-For': '203.0.113.9' })).status, 403);
assert.equal((await post('/api/auth/setup', account)).status, 200);
console.log('ok exige código na instalação remota');

// Trocar o X-Forwarded-For a cada tentativa não pode zerar o limite de login quando não há proxy confiável.
// A conexão do teste é local (proxy confiável), então vale o IP que o proxy acrescenta por último.
let status = 0;
for (let i = 0; i < 12; i++) {
  status = (await post('/api/auth/login', { email: account.email, password: 'errada123' }, { 'X-Forwarded-For': `198.51.100.${i}, 203.0.113.50` })).status;
}
assert.equal(status, 429);
console.log('ok limite de login ignora IP forjado');

process.exit(0);
