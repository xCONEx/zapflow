/**
 * O servidor não acessa a rede interna a partir de URL vinda de fora (mensagem de cliente, ferramenta, MCP).
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-seguranca-ssrf.mjs
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { isPrivateAddress, assertPublicUrl, safeFetch, __netGuardTest } from '../server/net-guard.mjs';
import { auditLeadWebsite } from '../server/packs.mjs';

// 1. Faixas internas, em todos os jeitos de escrever.
for (const ip of [
  '127.0.0.1', '127.1.2.3', '10.0.0.5', '172.20.1.1', '192.168.0.10', '169.254.169.254', '100.64.0.1', '0.0.0.0',
  '198.18.0.1', '192.0.0.170', '224.0.0.1', '255.255.255.255',
  '::', '::1', '[::1]', 'fd00::1', 'fc00::1', 'fe80::1', 'fe80::1%en0', 'fec0::1', 'ff02::1',
  '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::127.0.0.1', // IPv4 escrito como IPv6
  '64:ff9b::7f00:1', '2002:7f00:1::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', // NAT64, 6to4, Teredo
  'não-é-ip', '',
]) {
  assert.equal(isPrivateAddress(ip), true, `${ip} é interno`);
}
for (const ip of ['8.8.8.8', '1.1.1.1', '200.147.3.157', '2606:4700:4700::1111', '2804:14c:65::1']) {
  assert.equal(isPrivateAddress(ip), false, `${ip} é público`);
}

// 2. URLs recusadas antes de qualquer conexão.
for (const u of [
  'http://localhost:4180/api/health',
  'http://localhost./',
  'http://[::ffff:7f00:1]/',
  'http://[::ffff:127.0.0.1]/',
  'http://0x7f.1/',
  'http://2130706433/',
  'http://0177.0.0.1/',
  'http://169.254.169.254/latest/meta-data/',
  'http://[fd00::1]/',
]) {
  await assert.rejects(assertPublicUrl(u), /interno|privado|resolver/, `${u} deveria ser recusada`);
}
await assert.rejects(assertPublicUrl('file:///etc/passwd'), /http/);
await assert.rejects(assertPublicUrl('gopher://exemplo.com/'), /http/);
await assert.rejects(assertPublicUrl('http://usuario:senha@exemplo.com/'), /usuário e senha/);

// Serviço "interno" na própria máquina: conta quantas requisições chegaram e o que veio.
function listen(host, handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler).listen(0, host, () => resolve(srv));
  });
}
const interno = { hits: 0, auth: [] };
const srvInterno = await listen('127.0.0.1', (req, res) => {
  interno.hits += 1;
  interno.auth.push(req.headers.authorization || null);
  res.end('<title>segredo interno</title>');
});
const pInterno = srvInterno.address().port;

// 3. Nenhum jeito de escrever o endereço chega no serviço interno.
for (const u of [
  `http://127.0.0.1:${pInterno}/admin`,
  `http://[::ffff:7f00:1]:${pInterno}/admin`,
  `http://[::ffff:127.0.0.1]:${pInterno}/admin`,
  `http://0x7f.1:${pInterno}/admin`,
  `http://2130706433:${pInterno}/admin`,
  `http://localhost:${pInterno}/admin`,
  `127.0.0.1:${pInterno}/admin`, // sem http://, a auditoria completa com https://
]) {
  const out = await auditLeadWebsite(u);
  assert.equal(out.ok, false, `auditoria recusa ${u}`);
}
assert.equal(interno.hits, 0, 'nenhuma requisição chegou no serviço interno');

// 4. DNS rebinding: o nome parece público, mas na hora de conectar aponta para dentro.
let consultas = 0;
__netGuardTest.lookup = (_host, _opts, cb) => {
  consultas += 1;
  cb(null, consultas === 1 ? [{ address: '8.8.8.8', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]);
};
await assertPublicUrl(`http://site-do-cliente.test:${pInterno}/`); // a 1ª resposta é pública
await assert.rejects(safeFetch(`http://site-do-cliente.test:${pInterno}/`), /interno|privado/);
// Nome que devolve um IP público e um interno juntos também é recusado.
__netGuardTest.lookup = (_h, _o, cb) => cb(null, [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]);
await assert.rejects(safeFetch(`http://misto.test:${pInterno}/`), /interno|privado/);
__netGuardTest.lookup = null;
assert.equal(interno.hits, 0, 'DNS rebinding não chega no serviço interno');

// 5. Redirecionamentos: um site "público" (simulado) não consegue mandar para dentro.
let destinoRedirect = '';
const srvPublico = await listen('127.0.0.1', (req, res) => {
  if (req.url === '/grande') { res.end('x'.repeat(50_000)); return; }
  if (req.url === '/ok') { res.setHeader('X-Teste', 'sim'); res.end('olá'); return; }
  res.writeHead(302, { Location: destinoRedirect });
  res.end();
});
const pPublico = srvPublico.address().port;
__netGuardTest.allow.add('127.0.0.1'); // só o "site público" simulado; o resto continua bloqueado
__netGuardTest.lookup = (host, _o, cb) => {
  if (host === 'interno.test') return cb(null, [{ address: '10.0.0.7', family: 4 }]);
  cb(null, [{ address: '127.0.0.1', family: 4 }]);
};

for (const destino of [
  'http://169.254.169.254/latest/meta-data/',
  'http://[::1]/',
  'http://[::ffff:a9fe:a9fe]/',
  'http://interno.test/',
  'file:///etc/passwd',
]) {
  destinoRedirect = destino;
  await assert.rejects(safeFetch(`http://publico.test:${pPublico}/r`), /interno|privado|http/, `redirect para ${destino}`);
}

// Login não vai junto para outro site no redirecionamento.
destinoRedirect = `http://outro-site.test:${pInterno}/`;
const { res: final } = await safeFetch(`http://publico.test:${pPublico}/r`, { headers: { Authorization: 'Bearer segredo' } });
assert.equal(final.status, 200);
assert.deepEqual(interno.auth, [null], 'Authorization não pode ir para outro site');
interno.hits = 0;

// Lista de hosts permitidos vale em cada salto.
destinoRedirect = `http://evil.test:${pPublico}/ok`;
await assert.rejects(
  safeFetch(`http://raw.githubusercontent.com:${pPublico}/r`, { allowHosts: ['raw.githubusercontent.com'] }),
  /fora do permitido/,
);

// Limite de tamanho e resposta normal.
await assert.rejects(safeFetch(`http://publico.test:${pPublico}/grande`, { maxBytes: 10_000 }), /grande demais/);
const { res: ok, url: okUrl } = await safeFetch(`http://publico.test:${pPublico}/ok`);
assert.equal(ok.ok, true);
assert.equal(await ok.text(), 'olá');
assert.equal(ok.headers.get('x-teste'), 'sim');
assert.equal(okUrl, `http://publico.test:${pPublico}/ok`);

__netGuardTest.allow.clear();
__netGuardTest.lookup = null;
srvInterno.close();
srvPublico.close();

console.log('✅ Requisições para a rede interna bloqueadas (IPv4/IPv6 disfarçado, DNS rebinding, redirecionamentos, tamanho).');
