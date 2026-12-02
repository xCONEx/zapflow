// Uso: NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-media-backup.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.ZAPFLOW_TEST_MEMORY, '1');
process.env.PORT = '4993';
delete process.env.HOST;

const { db, getSetting, setSetting } = await import('../server/db.mjs');
await import('../server/index.mjs');
const { handleInboundMessage } = await import('../server/inbound.mjs');
const { saveMedia } = await import('../server/media.mjs');
const { createBackup, listBackups, scheduleRestore } = await import('../server/backup.mjs');
const { applyPendingRestore } = await import('../server/restore.mjs');
setSetting('ai_config', { ...getSetting('ai_config', {}), autoReply: false });
await new Promise((r) => setTimeout(r, 300));

async function call(p, { cookie, method = 'GET', body } = {}) {
  const res = await fetch('http://127.0.0.1:4993' + p, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const raw = Buffer.from(await res.arrayBuffer());
  let json = {};
  try { json = JSON.parse(raw); } catch {}
  return { status: res.status, json, raw, headers: res.headers, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

const owner = (await call('/api/auth/setup', { method: 'POST', body: { name: 'Dono', email: 'dono@exemplo.com', password: 'Senha1234' } })).cookie;
const A = (await call('/api/companies', { cookie: owner })).json.companies[0].id;
await call(`/api/companies/${A}`, { cookie: owner, method: 'PUT', body: { name: 'Alfa', keywords: 'alfa' } });
const B = (await call('/api/companies', { cookie: owner, method: 'POST', body: { name: 'Beta', keywords: 'beta' } })).json.id;
for (const [email, company] of [['a@exemplo.com', A], ['b@exemplo.com', B]]) {
  await call('/api/users', { cookie: owner, method: 'POST', body: { name: email, email, password: 'Senha1234', companyIds: [company] } });
}
const login = async (email) => (await call('/api/auth/login', { method: 'POST', body: { email, password: 'Senha1234' } })).cookie;
const [ana, bia] = [await login('a@exemplo.com'), await login('b@exemplo.com')];

let downloads = 0;
const photo = { type: 'image', load: async () => { downloads++; return saveMedia(Buffer.from('imagem-falsa'), 'image/jpeg'); } };
const message = { phone: '5500000000020', name: 'Cliente', text: 'foto para a alfa', media: photo, waId: 'm1', send: async () => {} };
await handleInboundMessage(message);
await handleInboundMessage(message);
assert.equal(downloads, 1, 'reenvio não baixa de novo');

const contact = db.prepare('SELECT id FROM contacts WHERE phone = ?').get('5500000000020').id;
let inbox = (await call('/api/company-inbox', { cookie: ana })).json;
assert.equal(inbox.conversations[0].unread, 1);
const thread = (await call(`/api/company-inbox/messages?contact=${contact}&company=${A}`, { cookie: ana })).json.messages;
const received = thread.find((m) => m.media);
assert.equal(received.media.type, 'image');
inbox = (await call('/api/company-inbox', { cookie: ana })).json;
assert.equal(inbox.conversations[0].unread, 0);
console.log('ok mídia recebida e contador de não lidas');

assert.equal((await call(received.media.url, { cookie: ana })).raw.toString(), 'imagem-falsa');
assert.equal((await call(received.media.url, { cookie: bia })).status, 403);
assert.equal((await call(received.media.url)).status, 401);
console.log('ok arquivo só para a empresa dona');

const page = 'data:text/html;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');
const sent = await call('/api/company-inbox/send', { cookie: ana, method: 'POST', body: { contactId: contact, companyId: A, attachment: { name: '../../pagina.html', dataUrl: page } } });
assert.equal(sent.status, 200);
assert.equal(sent.json.sent, false, 'sem WhatsApp conectado');
const last = (await call(`/api/company-inbox/messages?contact=${contact}&company=${A}`, { cookie: ana })).json.messages.at(-1);
const download = await call(last.media.url, { cookie: ana });
assert.match(download.headers.get('content-disposition'), /^attachment/);
assert.equal(download.headers.get('content-type'), 'application/octet-stream');
assert.ok(!last.media.name.includes('/'));
console.log('ok HTML enviado como anexo nunca abre no navegador');

assert.equal((await call('/api/backups', { cookie: ana })).status, 403);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapflow-bkp-'));
const file = path.join(dir, 'crm.sqlite');
let sample = new DatabaseSync(file);
sample.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('antes')");
fs.writeFileSync(path.join(dir, '.secret.key'), 'chave');
const name = createBackup(sample, dir);
sample.exec("UPDATE t SET v = 'depois'");
sample.close();
assert.equal(scheduleRestore(dir, '../../etc'), false);
assert.equal(scheduleRestore(dir, name), true);
assert.equal(applyPendingRestore(dir), name);
sample = new DatabaseSync(file);
assert.equal(sample.prepare('SELECT v FROM t').get().v, 'antes');
for (let i = 0; i < 9; i++) createBackup(sample, dir);
assert.equal(listBackups(dir).length, 7);
sample.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log('ok backup, restauração e retenção');

process.exit(0);
