import crypto from 'node:crypto';
import { getSetting, setSetting } from './db.mjs';

const SECRET_KEY = 'whatsapp_webhook_secret';
const FAIL_WINDOW_MS = 60 * 1000;
const FAIL_MAX = 20;
const failures = new Map(); // ip -> timestamps das tentativas recusadas

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Segredo dos provedores não oficiais (Evolution, Z-API, UAZAPI, WAHA). Criado no primeiro uso.
export function getWebhookSecret() {
  let secret = String(getSetting(SECRET_KEY, '') || '');
  if (!secret) {
    secret = 'zfh_' + crypto.randomBytes(24).toString('hex');
    setSetting(SECRET_KEY, secret);
  }
  return secret;
}

// Payload da Meta (com `entry`) exige X-Hub-Signature-256. Os demais exigem o segredo do ZapFlow.
export function checkWebhookAuth(req, appSecret) {
  if (Array.isArray(req.body?.entry)) {
    if (!appSecret) return 'Configure o App Secret da Meta em Conexões para receber mensagens.';
    if (!req.rawBody) return 'Corpo da requisição indisponível para conferir a assinatura.';
    const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(req.rawBody).digest('hex');
    return safeEqual(req.headers['x-hub-signature-256'], expected) ? null : 'Assinatura X-Hub-Signature-256 ausente ou inválida.';
  }
  const provided = req.headers['x-zapflow-secret'] || req.query?.secret;
  return safeEqual(provided, getWebhookSecret()) ? null : 'Segredo do webhook ausente ou inválido.';
}

// Conta apenas recusas, para não limitar o tráfego legítimo do provedor.
// Usa o endereço do socket: X-Forwarded-For pode ser forjado por quem chama.
export function registerWebhookFailure(req) {
  const ip = req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  const recent = (failures.get(ip) || []).filter((ts) => now - ts < FAIL_WINDOW_MS);
  recent.push(now);
  failures.set(ip, recent.slice(-(FAIL_MAX + 1)));
  if (failures.size > 5000) failures.clear();
  return recent.length > FAIL_MAX;
}
