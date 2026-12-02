/**
 * SDK de rastreamento num site do cliente (outra origem): o navegador só deixa mandar o evento
 * se o ZapFlow liberar aquela origem. Só origens cadastradas no site, e sem cookie.
 *   node scripts/test-rastreamento-cors.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const { api, base, stop } = await startTestServer();
const preflight = (origin) =>
  fetch(`${base}/t/collect`, {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
  });

try {
  const r = await api('/api/tracking/v3/sites', {
    method: 'POST',
    body: { name: 'Loja', domain: 'loja.com.br', allowed_origins: 'https://loja.com.br', consent_mode: false },
  });
  assert.equal(r.status, 201, r.text);
  const key = r.json.site.public_key;

  const ok = await preflight('https://loja.com.br');
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://loja.com.br', 'origem cadastrada é liberada');
  assert.equal(ok.headers.get('access-control-allow-credentials'), null, 'sem cookie na rota pública');

  const outra = await preflight('https://golpe.example');
  assert.equal(outra.headers.get('access-control-allow-origin'), null, 'origem não cadastrada continua barrada');

  const ev = await fetch(`${base}/t/collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://loja.com.br' },
    body: JSON.stringify({ site_key: key, event_name: 'page_view', event_id: 'evt_cors_1', visitor_id: 'v1', session_id: 's1', page_url: 'https://loja.com.br/' }),
  });
  assert.ok(ev.ok, `evento do site cadastrado entra: ${ev.status} ${await ev.text()}`);
  assert.equal(ev.headers.get('access-control-allow-origin'), 'https://loja.com.br');

  // O painel continua fechado para essa origem.
  const painel = await fetch(`${base}/api/bootstrap`, { headers: { Origin: 'https://loja.com.br' } });
  assert.equal(painel.headers.get('access-control-allow-origin'), null, 'origem do site não ganha acesso à API do painel');

  console.log('✅ SDK de rastreamento funciona no site do cliente, só nas origens cadastradas.');
} finally {
  stop();
}
