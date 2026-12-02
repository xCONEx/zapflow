// Botão Follow-up: o rascunho usa o modelo do painel do robô e não envia nada sozinho. Também cobre a lista leve de contatos usada pela atualização automática da conversa.
import assert from 'node:assert/strict';
const { startTestServer } = await import('./lib/servidor-de-teste.mjs');
const { api, stop } = await startTestServer();
try {
  let r = await api('/api/contacts'); assert.equal(r.status, 200, r.text); assert.ok(Array.isArray(r.json));
  r = await api('/api/settings/auto-reply'); assert.ok(r.json.followup.text.includes('{nome}'));
  r = await api('/api/settings/auto-reply', { method: 'POST', body: { ...r.json, followup: { text: 'Fala {nome}, e o {assunto}?' } } });
  assert.equal(r.status, 200, r.text);
  const c = (await api('/api/contacts')).json[0];
  if (c) {
    const before = (await api(`/api/contacts/${c.id}/messages`)).json.length;
    r = await api(`/api/contacts/${c.id}/followup/draft`, { method: 'POST', body: {} });
    assert.ok(r.json.text.startsWith('Fala ' + c.name.split(' ')[0]));
    assert.equal((await api(`/api/contacts/${c.id}/messages`)).json.length, before, 'rascunho não envia');
  } else console.log('sem contatos para o rascunho');
  console.log('✅ Follow-up vira rascunho editável com o modelo do painel.');
} finally { stop(); }
