// Bloqueia requisições do servidor para a rede interna (SSRF): loopback, redes privadas,
// link-local (inclui o endereço de metadados da nuvem 169.254.169.254) e afins.
import dns from 'node:dns/promises';
import net from 'node:net';

export function isPrivateAddress(ip) {
  const v = String(ip).toLowerCase();
  if (net.isIPv4(v)) {
    const [a, b] = v.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) || // link-local / metadados da nuvem
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

/** Lança erro se a URL não for http(s) ou se o host resolver para endereço interno. */
export async function assertPublicUrl(raw) {
  const u = new URL(raw);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Só endereços http(s) são permitidos.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (!addrs.length || addrs.some(isPrivateAddress)) throw new Error('Endereço interno ou privado não é permitido.');
  return u;
}

/**
 * fetch que só acessa endereço público e confere cada redirecionamento (até 5).
 * Devolve a resposta e a URL final. Limite: não protege contra DNS que muda entre a checagem e a conexão.
 */
export async function safeFetch(url, init = {}) {
  let current = String(url);
  for (let i = 0; i < 6; i += 1) {
    await assertPublicUrl(current);
    const res = await fetch(current, { ...init, redirect: 'manual' });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).toString();
      continue;
    }
    return { res, url: current };
  }
  throw new Error('Redirecionamentos demais.');
}
