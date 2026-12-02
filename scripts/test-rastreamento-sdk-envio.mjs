/**
 * SDK no site do cliente (outra origem): os eventos precisam sair por fetch sem cookie.
 * O navegador manda o sendBeacon sempre com cookie e descarta o envio porque o /t/collect não
 * libera credenciais, mas o beacon devolve true e nada chegava. Aqui o SDK servido pelo próprio
 * servidor roda num navegador simulado, e cada envio é repassado ao servidor com a origem do site.
 *   node scripts/test-rastreamento-sdk-envio.mjs
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const { api, base, stop } = await startTestServer();
try {
  const r = await api('/api/tracking/v3/sites', {
    method: 'POST',
    body: { name: 'Loja', domain: 'loja.com.br', allowed_origins: 'https://loja.com.br', consent_mode: false },
  });
  assert.equal(r.status, 201, r.text);
  const sdk = await (await fetch(`${base}/t/sdk.js?key=${r.json.site.public_key}`)).text();

  const pagina = new URL('https://loja.com.br/agendar?utm_source=instagram');
  const beacons = [];
  const envios = [];
  const guardado = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
  const window = { location: { href: pagina.href, origin: pagina.origin, pathname: pagina.pathname, search: pagina.search } };
  vm.runInNewContext(sdk, {
    window,
    document: { referrer: '', addEventListener() {} },
    navigator: { sendBeacon: (...a) => (beacons.push(a), true) },
    fetch: (url, opcoes) => {
      envios.push(opcoes);
      return fetch(url, { method: opcoes.method, headers: { ...opcoes.headers, Origin: pagina.origin }, body: opcoes.body });
    },
    localStorage: guardado(), sessionStorage: guardado(),
    Blob, URL, URLSearchParams, JSON, Math, Date, Object, String,
  });
  window.ZapFlowTrack.identify({ name: 'Cliente do Site', phone: '5531999990002' });
  await new Promise((res) => setTimeout(res, 500));

  assert.equal(beacons.length, 0, 'o SDK não usa sendBeacon');
  assert.ok(envios.length >= 3, 'session_started, page_view e lead_identified saíram');
  for (const o of envios) {
    assert.equal(o.credentials, 'omit', 'envio sem cookie');
    assert.equal(o.keepalive, true, 'keepalive: o envio sobrevive à saída da página');
  }
  const recentes = JSON.stringify((await api('/api/tracking/v3/events/recent')).json);
  for (const ev of ['page_view', 'lead_identified']) assert.ok(recentes.includes(ev), `${ev} chegou ao servidor`);

  console.log('✅ SDK manda os eventos do site do cliente sem cookie, e eles chegam.');
} finally {
  stop();
}
