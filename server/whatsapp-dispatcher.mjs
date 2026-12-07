import crypto from 'crypto';
import { getSetting, setSetting } from './db.mjs';
import { getDecryptedConnectionConfig } from './garimpo-system.mjs';
import { sendWhatsAppText as sendBaileysText, sendWhatsAppMedia as sendBaileysMedia, getWhatsAppStatus } from './baileys.mjs';
import { saveMedia, baseMime, MAX_INBOUND } from './media.mjs';

// Segredo do webhook: vai na URL cadastrada no gateway (?token=) ou no header X-ZapFlow-Token.
// Sem ele (ou sem a assinatura da Meta), qualquer um que alcançasse o servidor injetava mensagens
// e fazia o número conectado responder para qualquer telefone.
export function getWebhookToken() {
  let t = String(getSetting('webhook_token', '') || '');
  if (!t) {
    t = 'zwh_' + crypto.randomBytes(20).toString('hex');
    setSetting('webhook_token', t);
  }
  return t;
}

function hasValidWebhookToken(req) {
  const provided = String(req.query?.token || req.headers['x-zapflow-token'] || '');
  const t = getWebhookToken();
  const a = Buffer.from(provided);
  const b = Buffer.from(t);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function cleanDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

export function getActiveWhatsAppProvider() {
  const store = getSetting('garimpo_connections', {}) || {};
  const explicit = store.active?.whatsapp;
  if (explicit) return explicit;
  const metaCfg = getDecryptedConnectionConfig('whatsapp', 'meta');
  if (metaCfg.phoneNumberId && metaCfg.token) return 'meta';
  return 'baileys';
}

export async function sendWhatsAppTextUnified(phone, text, opts = {}) {
  const digits = cleanDigits(phone);
  if (!digits || !text) return { sent: false, reason: 'Telefone ou mensagem vazios.' };

  const provider = getActiveWhatsAppProvider();

  if (provider === 'meta') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    if (!cfg.phoneNumberId || !cfg.token) {
      return { sent: false, provider: 'meta', reason: 'API Oficial da Meta não configurada (Phone Number ID ou Token ausente).' };
    }
    try {
      const resp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.phoneNumberId)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: digits,
          type: 'text',
          text: { preview_url: false, body: String(text) },
        }),
        signal: AbortSignal.timeout(12000),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return {
          sent: false,
          provider: 'meta',
          reason: json?.error?.message || `Meta Cloud API HTTP ${resp.status}`,
        };
      }
      return { sent: true, provider: 'meta', official: true, messageId: json?.messages?.[0]?.id || null };
    } catch (err) {
      return { sent: false, provider: 'meta', reason: err?.message || 'Erro de rede na Meta Cloud API.' };
    }
  }

  if (provider === 'evolution') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'evolution');
    if (!cfg.url || !cfg.apiKey || !cfg.instancia) {
      return { sent: false, provider: 'evolution', reason: 'Evolution API incompleta.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const resp = await fetch(`${base}/message/sendText/${encodeURIComponent(cfg.instancia)}`, {
        method: 'POST',
        headers: { apikey: cfg.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: digits, text: String(text) }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'evolution', reason: `Evolution HTTP ${resp.status}` };
      return { sent: true, provider: 'evolution', official: false };
    } catch (err) {
      return { sent: false, provider: 'evolution', reason: err?.message || 'Erro Evolution API' };
    }
  }

  if (provider === 'zapi') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'zapi');
    if (!cfg.instancia || !cfg.token) {
      return { sent: false, provider: 'zapi', reason: 'Z-API incompleta.' };
    }
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.clientToken) headers['Client-Token'] = cfg.clientToken;
      const resp = await fetch(
        `https://api.z-api.io/instances/${encodeURIComponent(cfg.instancia)}/token/${encodeURIComponent(cfg.token)}/send-text`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ phone: digits, message: String(text) }),
          signal: AbortSignal.timeout(12000),
        }
      );
      if (!resp.ok) return { sent: false, provider: 'zapi', reason: `Z-API HTTP ${resp.status}` };
      return { sent: true, provider: 'zapi', official: false };
    } catch (err) {
      return { sent: false, provider: 'zapi', reason: err?.message || 'Erro Z-API' };
    }
  }

  if (provider === 'whatsmiau') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'whatsmiau');
    if (!cfg.apiKey || !cfg.instancia) {
      return { sent: false, provider: 'whatsmiau', reason: 'WhatsMiau incompleto: informe a API key e o nome da instância.' };
    }
    try {
      const base = (cfg.url || 'https://api.whatsmiau.dev/v2').replace(/\/+$/, '');
      const resp = await fetch(`${base}/message/sendText/${encodeURIComponent(cfg.instancia)}`, {
        method: 'POST',
        headers: { apikey: cfg.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: digits, text: String(text) }),
        signal: AbortSignal.timeout(12000),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) return { sent: false, provider: 'whatsmiau', reason: json?.message || json?.error || `WhatsMiau HTTP ${resp.status}` };
      return { sent: true, provider: 'whatsmiau', official: false, waId: json?.key?.id || null };
    } catch (err) {
      return { sent: false, provider: 'whatsmiau', reason: err?.message || 'Erro WhatsMiau' };
    }
  }

  if (provider === 'uazapi') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'uazapi');
    if (!cfg.url || !cfg.token) {
      return { sent: false, provider: 'uazapi', reason: 'UAZAPI incompleta.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const resp = await fetch(`${base}/send/text`, {
        method: 'POST',
        headers: { token: cfg.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: digits, text: String(text) }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'uazapi', reason: `UAZAPI HTTP ${resp.status}` };
      return { sent: true, provider: 'uazapi', official: false };
    } catch (err) {
      return { sent: false, provider: 'uazapi', reason: err?.message || 'Erro UAZAPI' };
    }
  }

  if (provider === 'waha') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'waha');
    if (!cfg.url) {
      return { sent: false, provider: 'waha', reason: 'WAHA não configurado.' };
    }
    try {
      const base = cfg.url.replace(/\/+$/, '');
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) headers['X-Api-Key'] = cfg.apiKey;
      const resp = await fetch(`${base}/api/sendText`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          session: cfg.session || 'default',
          chatId: `${digits}@c.us`,
          text: String(text),
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return { sent: false, provider: 'waha', reason: `WAHA HTTP ${resp.status}` };
      return { sent: true, provider: 'waha', official: false };
    } catch (err) {
      return { sent: false, provider: 'waha', reason: err?.message || 'Erro WAHA' };
    }
  }

  // Fallback: Baileys local (não oficial)
  const res = await sendBaileysText(phone, text, opts);
  return { ...res, sent: Boolean(res.sentViaWhatsApp), provider: 'baileys', official: false };
}

const GRAPH = 'https://graph.facebook.com/v21.0';

async function downloadMetaMedia(info) {
  const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
  const headers = { Authorization: `Bearer ${cfg.token}` };
  const lookup = await fetch(`${GRAPH}/${encodeURIComponent(info.id)}`, { headers, signal: AbortSignal.timeout(12000) });
  const found = await lookup.json();
  if (!lookup.ok || !found.url) throw new Error(found?.error?.message || 'Mídia indisponível na Meta.');
  if (Number(found.file_size || 0) > MAX_INBOUND) throw new Error('Arquivo grande demais.');
  const file = await fetch(found.url, { headers, signal: AbortSignal.timeout(30000) });
  if (!file.ok) throw new Error(`Download da mídia falhou (HTTP ${file.status}).`);
  return saveMedia(Buffer.from(await file.arrayBuffer()), found.mime_type || info.mime_type, info.filename);
}

export async function sendWhatsAppMediaUnified(phone, buffer, media, caption = '') {
  const provider = getActiveWhatsAppProvider();
  if (provider === 'baileys') return { ...(await sendBaileysMedia(phone, buffer, media, caption)), provider };
  if (provider !== 'meta') return { sent: false, provider, reason: `Envio de arquivos ainda não existe para o provedor ${provider}.` };
  const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
  if (!cfg.phoneNumberId || !cfg.token) return { sent: false, provider, reason: 'API Oficial da Meta não configurada.' };
  const headers = { Authorization: `Bearer ${cfg.token}` };
  const number = encodeURIComponent(cfg.phoneNumberId);
  try {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('file', new Blob([buffer], { type: baseMime(media.mime) }), media.name);
    const up = await fetch(`${GRAPH}/${number}/media`, { method: 'POST', headers, body: form, signal: AbortSignal.timeout(30000) });
    const uploaded = await up.json();
    if (!up.ok || !uploaded.id) return { sent: false, provider, reason: uploaded?.error?.message || `Upload falhou (HTTP ${up.status}).` };
    const content = { id: uploaded.id };
    if (caption && media.type !== 'audio') content.caption = caption;
    if (media.type === 'document') content.filename = media.name;
    const resp = await fetch(`${GRAPH}/${number}/messages`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: cleanDigits(phone), type: media.type, [media.type]: content }),
      signal: AbortSignal.timeout(12000),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) return { sent: false, provider, reason: json?.error?.message || `Meta Cloud API HTTP ${resp.status}` };
    return { sent: true, provider, official: true, messageId: json?.messages?.[0]?.id || null };
  } catch (err) {
    return { sent: false, provider, reason: err?.message || 'Erro de rede na Meta Cloud API.' };
  }
}

export function getWhatsAppStatusUnified() {
  const base = getWhatsAppStatus();
  const activeProvider = getActiveWhatsAppProvider();
  if (activeProvider === 'meta') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    const configured = Boolean(cfg.phoneNumberId && cfg.token);
    return {
      ...base,
      activeProvider: 'meta',
      official: true,
      status: configured ? 'connected' : 'disconnected',
      connectedUser: configured ? { id: cfg.phoneNumberId, name: `Meta Cloud API (${cfg.phoneNumberId})` } : null,
    };
  }
  return {
    ...base,
    activeProvider,
    official: false,
  };
}

export function registerWhatsAppWebhookRoutes(app, { onIncomingMessage }) {
  // Official Meta Cloud API Webhook Verification
  app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    if (mode === 'subscribe' && cfg.verifyToken && token === cfg.verifyToken) {
      return res.status(200).send(String(challenge || ''));
    }
    return res.status(403).json({ error: 'Verify token inválido para o webhook da Meta.' });
  });

  // URL do webhook com o token, para o painel (rota autenticada: só a /api/whatsapp/webhook é pública).
  app.get('/api/whatsapp/webhook-info', (req, res) => {
    res.json({ ok: true, token: getWebhookToken(), path: '/api/whatsapp/webhook' });
  });

  // Official Meta Cloud API Webhook Receiver (+ generic JSON webhook for Evolution/Z-API/WAHA)
  app.post('/api/whatsapp/webhook', async (req, res) => {
    try {
      const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
      const sig = req.headers['x-hub-signature-256'];
      // Aceita a assinatura da Meta (com o App Secret configurado) OU o token do webhook. Antes, sem o
      // header de assinatura, nada era conferido.
      let signedByMeta = false;
      if (cfg.appSecret && sig && req.body) {
        const expected = 'sha256=' + crypto.createHmac('sha256', cfg.appSecret).update(req.rawBody || Buffer.from(JSON.stringify(req.body))).digest('hex');
        if (String(sig).length !== expected.length || !crypto.timingSafeEqual(Buffer.from(String(sig)), Buffer.from(expected))) {
          return res.status(401).json({ error: 'Assinatura X-Hub-Signature-256 inválida.' });
        }
        signedByMeta = true;
      }
      if (!signedByMeta && !hasValidWebhookToken(req)) {
        return res.status(401).json({ error: 'Webhook sem assinatura da Meta e sem token válido. Use a URL mostrada em Conexões → WhatsApp.' });
      }

      const body = req.body || {};
      // 1) Official Meta Cloud API payload
      if (Array.isArray(body.entry)) {
        for (const entry of body.entry) {
          for (const change of entry.changes || []) {
            const val = change.value || {};
            const contacts = val.contacts || [];
            for (const msg of val.messages || []) {
              const from = cleanDigits(msg.from);
              const text = msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title || '';
              const kind = ['image', 'audio', 'video', 'document'].find((t) => t === msg.type && msg[t]?.id);
              const info = kind ? msg[kind] : null;
              if (!from || (!text && !info)) continue;
              const contactName = contacts.find((c) => cleanDigits(c.wa_id) === from)?.profile?.name || from;
              if (typeof onIncomingMessage === 'function') {
                const media = info && { type: kind, load: () => downloadMetaMedia(info) };
                await onIncomingMessage({ phone: from, name: contactName, text: text || info?.caption || '', media, waId: msg.id, provider: 'meta' });
              }
            }
          }
        }
        return res.status(200).json({ ok: true, provider: 'meta' });
      }

      // 2) WAHA (qualquer motor: WEBJS, NOWEB, GOWS):
      //    { event: 'message', session, payload: { id, from: '5566...@c.us', fromMe, body } }
      //    https://waha.devlike.pro/docs/how-to/events/
      if (typeof body.event === 'string' && body.payload && typeof body.payload === 'object') {
        const p = body.payload;
        const jid = String(p.from || '');
        // @lid não traz o número do cliente; grupos e status não são conversa de atendimento.
        const direct = jid.endsWith('@c.us') || jid.endsWith('@s.whatsapp.net');
        if (body.event === 'message' && !p.fromMe && direct && p.body && typeof onIncomingMessage === 'function') {
          const phone = cleanDigits(jid.split('@')[0]);
          await onIncomingMessage({
            phone,
            name: p._data?.notifyName || p._data?.pushName || phone,
            text: String(p.body),
            waId: p.id,
            provider: 'waha',
          });
        }
        return res.status(200).json({ ok: true, provider: 'waha' });
      }

      // 3) Generic webhook payload (Evolution / Z-API / UAZAPI)
      const phone = cleanDigits(body.phone || body.from || body.data?.key?.remoteJid || '');
      const text =
        body.text?.message ||
        body.message?.conversation ||
        body.data?.message?.conversation ||
        body.data?.message?.extendedTextMessage?.text ||
        body.body ||
        '';
      // Grupo, status, canal e mensagem que o próprio número mandou não são atendimento:
      // responder geraria conversa em laço ou a IA falando dentro de grupo.
      const chat = String(body.data?.key?.remoteJid || body.message?.chatid || body.chatId || body.phone || body.from || '');
      const fromMe = Boolean(body.fromMe || body.data?.key?.fromMe || body.message?.fromMe);
      const notChat = Boolean(body.isGroup || body.message?.isGroup) || /@g\.us$|@broadcast$|@newsletter$|-group$/i.test(chat);
      if (!fromMe && !notChat && phone && text && typeof onIncomingMessage === 'function') {
        await onIncomingMessage({
          phone,
          name: body.pushName || body.data?.pushName || body.senderName || phone,
          text: String(text),
          waId: body.data?.key?.id || body.messageId || body.id || undefined,
          provider: getActiveWhatsAppProvider(),
        });
      }
      return res.status(200).json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: err?.message || 'Erro ao processar webhook do WhatsApp.' });
    }
  });
}
