/**
 * O servidor não acessa a rede interna a partir de URL vinda de fora (mensagem de cliente, ferramenta, MCP).
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-seguranca-ssrf.mjs
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { isPrivateAddress, assertPublicUrl } from '../server/net-guard.mjs';
import { auditLeadWebsite } from '../server/packs.mjs';

for (const ip of ['127.0.0.1', '10.0.0.5', '172.20.1.1', '192.168.0.10', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0']) {
  assert.equal(isPrivateAddress(ip), true, `${ip} é interno`);
}
for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPrivateAddress(ip), false, `${ip} é público`);

await assert.rejects(assertPublicUrl('http://localhost:4180/api/health'), /interno/);
await assert.rejects(assertPublicUrl('file:///etc/passwd'), /http/);

// Um "site" na própria máquina não pode ser alcançado pela auditoria de site.
let acessos = 0;
const srv = http.createServer((_req, res) => { acessos += 1; res.end('<title>interno</title>'); }).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const { port } = srv.address();
const out = await auditLeadWebsite(`http://127.0.0.1:${port}/admin`);
srv.close();
assert.equal(out.ok, false, 'auditoria recusa endereço interno');
assert.equal(acessos, 0, 'nenhuma requisição chegou no serviço interno');

console.log('✅ Requisições para a rede interna bloqueadas.');
