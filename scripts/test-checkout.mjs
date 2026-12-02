// Uso: NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-checkout.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.ZAPFLOW_TEST_MEMORY, '1');
process.env.PORT = '4994';
delete process.env.HOST;

const { db } = await import('../server/db.mjs');
await import('../server/index.mjs');
const { applySale, normalize, isAuthentic } = await import('../server/checkout.mjs');
await new Promise((r) => setTimeout(r, 300));

// Vetor oficial da documentação da Kiwify
const raw = Buffer.from('{"order_id":"9b1c2d3e-0000-4000-8000-000000000001","order_status":"paid","webhook_event_type":"order_approved"}');
assert.ok(isAuthentic('kiwify', { rawBody: raw, query: { signature: 'bf18f352a4f981b91dfa3f6d8742a81080ab8c86' }, headers: {} }, 'kiwify-token-de-teste'));
console.log('ok assinatura Kiwify confere com o exemplo oficial');

async function call(path, { cookie, method = 'GET', body, rawBody, headers = {} } = {}) {
  const res = await fetch('http://127.0.0.1:4994' + path, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json', ...headers },
    body: rawBody ?? (body ? JSON.stringify(body) : undefined),
  });
  return { status: res.status, json: await res.json().catch(() => ({})), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const owner = (await call('/api/auth/setup', { method: 'POST', body: { name: 'Dono', email: 'dono@exemplo.com', password: 'Senha1234' } })).cookie;
const A = (await call('/api/companies', { cookie: owner })).json.companies[0].id;
await call(`/api/checkout/${A}`, { cookie: owner, method: 'PUT', body: { secrets: { cakto: 'seg-cakto' }, links: [{ name: 'Sinal', url: 'https://pay.cakto.com.br/abc' }, { name: 'ruim', url: 'javascript:alert(1)' }] } });
const config = (await call(`/api/checkout/${A}`, { cookie: owner })).json;
assert.equal(config.configured.cakto, true);
assert.ok(!JSON.stringify(config).includes('seg-cakto'), 'segredo não volta para a tela');
assert.equal(config.links.length, 1);
assert.ok(Object.values(config.messages).every((m) => !m.enabled), 'envio automático começa desligado');

const hook = `/api/checkout-hook/cakto/${A}`;
const order = (event, id = 'ped-1') => ({ secret: 'seg-cakto', event, data: { id, amount: 97, customer: { name: 'Maria Souza', phone: '5511988887777' }, product: { name: 'Curso' }, checkoutUrl: 'https://pay.cakto.com.br/abc' } });
assert.equal((await call(hook, { method: 'POST', body: { ...order('purchase_approved'), secret: 'errado' } })).status, 401);
const body = JSON.stringify(order('pix_gerado'));
const ts = String(Math.floor(Date.now() / 1000));
const sign = 'v1=' + crypto.createHmac('sha256', 'seg-cakto').update(`${ts}.${body}`).digest('hex');
assert.equal((await call(hook, { method: 'POST', rawBody: body, headers: { 'X-Cakto-Timestamp': ts, 'X-Cakto-Signature': 'v1=00' } })).status, 401, 'assinatura ruim não cai no segredo do corpo');
assert.equal((await call(hook, { method: 'POST', rawBody: body, headers: { 'X-Cakto-Timestamp': ts, 'X-Cakto-Signature': sign } })).status, 200);
assert.equal((await call(hook, { method: 'POST', body: order('purchase_approved') })).status, 200);
assert.equal((await call(hook, { method: 'POST', body: order('purchase_approved') })).status, 200);
assert.equal(db.prepare("SELECT COUNT(*) c FROM checkout_events WHERE kind = 'approved'").get().c, 1);
const contact = db.prepare("SELECT * FROM contacts WHERE phone = '5511988887777'").get();
assert.equal(contact.stage, 'fechado');
assert.equal(db.prepare("SELECT COUNT(*) c FROM messages WHERE contact_id = ? AND sender = 'ai'").get(contact.id).c, 0);
console.log('ok Cakto: autentica, não duplica e não envia com o automático desligado');

await call(`/api/checkout/${A}`, { cookie: owner, method: 'PUT', body: { messages: { abandoned: { enabled: true, text: 'Oi {nome}, {produto}: {link}' } } } });
const sent = [];
const send = async (phone, text) => { sent.push(text); return { sent: true }; };
const run = async (payload) => { for (const sale of normalize('cakto', payload)) await applySale(A, 'cakto', sale, send)?.(); };
await run(order('pix_expirado'));
assert.equal(sent.length, 0, 'não cobra quem já pagou');
await run({ event: 'checkout_abandonment', data: { customerName: 'João Lima', customerCellphone: '(11) 97777-6666', product: { name: 'Mentoria' }, checkoutUrl: 'https://pay.cakto.com.br/x', createdAt: 't1', offer: { id: 'o' } } });
assert.deepEqual(sent, ['Oi João, Mentoria: https://pay.cakto.com.br/x']);
assert.ok(db.prepare("SELECT 1 FROM contacts WHERE phone = '5511977776666'").get());
console.log('ok recuperação envia só para quem não pagou');

await call('/api/users', { cookie: owner, method: 'POST', body: { name: 'Ana', email: 'ana@exemplo.com', password: 'Senha1234', companyIds: [A] } });
const ana = (await call('/api/auth/login', { method: 'POST', body: { email: 'ana@exemplo.com', password: 'Senha1234' } })).cookie;
assert.equal((await call(`/api/checkout/${A}`, { cookie: ana })).status, 403);
assert.equal((await call('/api/company-inbox/links', { cookie: ana })).json.links[A].length, 1);
console.log('ok equipe usa os links, mas não vê a configuração');

await call(`/api/checkout/${A}`, { cookie: owner, method: 'PUT', body: { secrets: { hotmart: 'hot-123' } } });
const hot = (event) => ({ event, id: 'ev1', data: { purchase: { transaction: 'HP1', price: { value: 197 } }, buyer: { name: 'Rui Alves', checkout_phone_code: '11', checkout_phone: '966665555' }, product: { name: 'Mentoria' } } });
const hm = `/api/checkout-hook/hotmart/${A}`;
assert.equal((await call(hm, { method: 'POST', body: hot('PURCHASE_APPROVED') })).status, 401);
for (const event of ['PURCHASE_APPROVED', 'PURCHASE_COMPLETE']) {
  assert.equal((await call(hm, { method: 'POST', body: hot(event), headers: { 'X-HOTMART-HOTTOK': 'hot-123' } })).status, 200);
}
assert.equal(db.prepare("SELECT COUNT(*) c FROM checkout_events WHERE provider = 'hotmart'").get().c, 1);
assert.ok(db.prepare("SELECT 1 FROM contacts WHERE phone = '5511966665555'").get());
console.log('ok Hotmart: hottok, telefone com DDD e compra sem duplicar');

process.exit(0);
