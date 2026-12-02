// Uso: NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-multi-company.mjs
import assert from 'node:assert/strict';

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.ZAPFLOW_TEST_MEMORY, '1');
process.env.PORT = '4992';
delete process.env.HOST;

const { db, getSetting, setSetting } = await import('../server/db.mjs');
await import('../server/index.mjs');
const { handleInboundMessage } = await import('../server/inbound.mjs');
setSetting('ai_config', { ...getSetting('ai_config', {}), autoReply: false });
// a pausa por resposta humana tem teste próprio; aqui o que se testa é o roteamento
setSetting('auto_reply_rules', { humanPauseHours: 0, aiDebounceSec: 0 });
await new Promise((r) => setTimeout(r, 300));

const BASE = 'http://127.0.0.1:4992';
async function call(path, { cookie, method = 'GET', body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

const owner = (await call('/api/auth/setup', { method: 'POST', body: { name: 'Dono', email: 'dono@exemplo.com', password: 'Senha1234' } })).cookie;

for (const path of ['/API/bootstrap', '/Api/mcp/info', '/API/companies', '/api/COMPANY-INBOX']) {
  assert.equal((await call(path)).status, 401, `${path} exige login`);
}
console.log('ok maiúsculas não furam o login');
assert.equal((await call('/api/auth/audit', { cookie: owner })).status, 200);
assert.equal((await call('/api/auth/change-password', { cookie: owner, method: 'POST', body: { currentPassword: 'Senha1234', newPassword: 'Senha1234' } })).status, 200);
console.log('ok rotas de conta funcionam');

const send = [];
const inbound = (phone, text) => handleInboundMessage({ phone, name: `Cliente ${phone.slice(-2)}`, text, send: async (t) => send.push(t) });

// Histórico anterior à segunda empresa
await inbound('5500000000010', 'mensagem antiga');
const A = (await call('/api/companies', { cookie: owner })).json.companies[0].id;
await call(`/api/companies/${A}`, { cookie: owner, method: 'PUT', body: { name: 'Alfa Filmes', keywords: 'casamento' } });
const B = (await call('/api/companies', { cookie: owner, method: 'POST', body: { name: 'Beta Som', keywords: 'estúdio, ensaio' } })).json.id;
assert.equal(db.prepare("SELECT company_id FROM messages WHERE body = 'mensagem antiga'").get().company_id, A);
console.log('ok histórico fica na empresa original');

const idOf = (phone) => db.prepare('SELECT id FROM contacts WHERE phone = ?').get(phone).id;
const companyOf = (body) => db.prepare('SELECT company_id FROM messages WHERE body = ?').get(body).company_id;

await inbound('5500000000011', 'quero orçar um casamento');
assert.equal(companyOf('quero orçar um casamento'), A);
await inbound('5500000000012', 'preciso do estudio');
assert.equal(companyOf('preciso do estudio'), B);
console.log('ok palavra-chave define a empresa');

send.length = 0;
await inbound('5500000000013', 'oi');
assert.equal(send.length, 1);
assert.match(send[0], /1 - Alfa Filmes\n2 - Beta Som/);
assert.equal(companyOf('oi'), null);
await inbound('5500000000013', 'tudo bem?');
assert.equal(send.length, 1, 'não repete a pergunta');
await inbound('5500000000013', '2');
assert.equal(companyOf('oi'), B);
assert.equal(companyOf('tudo bem?'), B);
console.log('ok número compartilhado pergunta e aplica a escolha');

await call('/api/users', { cookie: owner, method: 'POST', body: { name: 'Ana', email: 'ana@exemplo.com', password: 'Senha1234', companyIds: [A] } });
const ana = (await call('/api/auth/login', { method: 'POST', body: { email: 'ana@exemplo.com', password: 'Senha1234' } })).cookie;

for (const path of ['/api/bootstrap', '/API/bootstrap', '/api/mcp/info', '/api/companies', '/api/users', '/api/audio/x.ogg', '/api/auth/audit', `/api/contacts/${idOf('5500000000012')}/messages`]) {
  assert.equal((await call(path, { cookie: ana })).status, 403, `equipe não acessa ${path}`);
}
const view = (await call('/api/company-inbox', { cookie: ana })).json;
assert.deepEqual(view.companies.map((c) => c.id), [A]);
assert.ok(view.conversations.length >= 2 && view.conversations.every((c) => c.companyId === A));
assert.equal((await call(`/api/company-inbox/messages?contact=${idOf('5500000000012')}&company=${B}`, { cookie: ana })).status, 403);
assert.equal((await call(`/api/company-inbox/messages?contact=${idOf('5500000000012')}`, { cookie: ana })).status, 403, 'triagem é do dono');
assert.deepEqual((await call(`/api/company-inbox/messages?contact=${idOf('5500000000012')}&company=${A}`, { cookie: ana })).json.messages, []);
const bad = { contactId: idOf('5500000000012'), companyId: A, text: 'intrusa' };
assert.equal((await call('/api/company-inbox/send', { cookie: ana, method: 'POST', body: bad })).status, 404);
assert.equal((await call('/api/company-inbox/transfer', { cookie: ana, method: 'POST', body: { contactId: bad.contactId, from: B, to: A } })).status, 403);
console.log('ok equipe da empresa A não lê nem mexe na empresa B');

const c11 = idOf('5500000000011');
assert.equal((await call('/api/company-inbox/send', { cookie: ana, method: 'POST', body: { contactId: c11, companyId: A, text: 'resposta da Ana' } })).status, 200);
assert.equal(companyOf('resposta da Ana'), A);
assert.equal((await call('/api/company-inbox/transfer', { cookie: ana, method: 'POST', body: { contactId: c11, from: A, to: B } })).status, 200);
await inbound('5500000000011', 'agora é com a outra');
assert.equal(companyOf('agora é com a outra'), B);
const after = (await call(`/api/company-inbox/messages?contact=${c11}&company=${A}`, { cookie: ana })).json.messages.map((m) => m.body);
assert.ok(after.includes('resposta da Ana') && !after.includes('agora é com a outra'));
assert.equal((await call('/api/company-inbox/send', { cookie: ana, method: 'POST', body: { contactId: c11, companyId: A, text: 'tarde demais' } })).status, 409);
console.log('ok transferência separa o histórico');

db.prepare("UPDATE contact_routing SET updated_at = '2020-01-01T00:00:00.000Z' WHERE contact_id = ?").run(c11);
send.length = 0;
await inbound('5500000000011', 'voltei');
assert.equal(send.length, 1);
assert.equal(companyOf('voltei'), null);
console.log('ok atendimento parado pergunta de novo');

setSetting('ai_config', { ...getSetting('ai_config', {}), autoReply: true, apiKey: '' });
setSetting('auto_reply_rules', { aiDebounceSec: 0, humanPauseHours: 0 });
send.length = 0;
await inbound('5500000000030', 'quero orçar um casamento');
assert.ok(send.every((t) => !/BYOK|Conexões/.test(t)), 'cliente não recebe aviso de configuração');
assert.equal(db.prepare("SELECT COUNT(*) c FROM messages WHERE body LIKE '%BYOK%'").get().c, 0);
console.log('ok sem chave de IA nada interno vai para o cliente');

process.exit(0);
