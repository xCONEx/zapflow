// Sobe o servidor de verdade numa porta livre, com banco em memória, e devolve
// um `api()` já autenticado como admin. Para testar rotas HTTP.
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

export async function startTestServer() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.mjs')], {
    env: { ...process.env, NODE_ENV: 'test', ZAPFLOW_TEST_MEMORY: '1', PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const stop = () => child.kill();

  for (let i = 0; ; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {}
    if (i > 100) {
      stop();
      throw new Error('Servidor de teste não subiu.');
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  let cookie = '';
  const api = async (p, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text };
  };

  const admin = { name: 'Admin Teste', email: 'admin@teste.local', password: 'SenhaForte123' };
  await api('/api/auth/setup', { method: 'POST', body: admin });
  if (!cookie) await api('/api/auth/login', { method: 'POST', body: { email: admin.email, password: admin.password } });

  // Resposta HTTP crua (para conferir cabeçalhos), com a sessão do admin.
  const raw = (p) => fetch(`${base}${p}`, { headers: { Cookie: cookie, Origin: base } });

  return { api, raw, base, stop };
}
