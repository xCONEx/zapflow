import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import makeWASocket, { downloadMediaMessage, DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion } from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { handleInboundMessage } from './inbound.mjs';
import { saveMedia, MAX_INBOUND } from './media.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUTH_DIR = path.resolve(__dirname, '..', 'data', 'baileys-auth');

let sock = null;
let status = 'disconnected'; // 'disconnected' | 'connecting' | 'qr' | 'connected'
let qrDataUrl = null;
let connectedUser = null;
let lastError = null;
let reconnectTries = 0;
let manualStop = false;

export function getWhatsAppStatus() {
  return {
    status,
    qrDataUrl,
    connectedUser,
    lastError,
  };
}

export async function connectWhatsApp() {
  if (status === 'connecting' || status === 'connected') {
    return getWhatsAppStatus();
  }
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  manualStop = false;
  status = 'connecting';
  qrDataUrl = null;
  lastError = null;

  try {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
    } catch {
      version = undefined;
    }

    sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      logger: pino({ level: 'silent' }),
      browser: ['ZapFlow OS', 'Chrome', '1.0.0'],
      syncFullHistory: false,
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        status = 'qr';
        try {
          qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 1 });
        } catch (err) {
          lastError = err.message;
        }
      }
      if (connection === 'open') {
        status = 'connected';
        reconnectTries = 0;
        qrDataUrl = null;
        lastError = null;
        connectedUser = {
          id: sock?.user?.id || '',
          name: sock?.user?.name || 'WhatsApp Conectado',
        };
      }
      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = code !== DisconnectReason.loggedOut;
        status = 'disconnected';
        qrDataUrl = null;
        connectedUser = null;
        sock = null;
        if (code === DisconnectReason.loggedOut) {
          lastError = 'Sessão desconectada no celular. Clique em Conectar para gerar novo QR.';
        } else if (shouldReconnect && !manualStop) {
          // 515 (restartRequired) é normal logo depois de ler o QR: reconecta sozinho.
          lastError = code === DisconnectReason.restartRequired ? null : `Conexão interrompida (código ${code || 'desconhecido'}). Reconectando…`;
          reconnectTries += 1;
          const wait = Math.min(30_000, 1000 * 2 ** Math.min(reconnectTries, 5));
          setTimeout(() => connectWhatsApp().catch(() => {}), code === DisconnectReason.restartRequired ? 500 : wait);
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const m of messages) {
        if (!m.message || m.key.fromMe) continue;
        const remoteJid = m.key.remoteJid || '';
        if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') continue;

        const content = m.message.documentWithCaptionMessage?.message || m.message;
        const type = ['image', 'audio', 'video', 'document'].find((t) => content[`${t}Message`]);
        const file = type ? content[`${type}Message`] : null;
        const body = content.conversation || content.extendedTextMessage?.text || file?.caption || '';
        if (!body.trim() && !file) continue;
        const media = file && {
          type,
          load: async () => {
            if (Number(file.fileLength || 0) > MAX_INBOUND) throw new Error('Arquivo grande demais.');
            const buffer = await downloadMediaMessage(m, 'buffer', {});
            return saveMedia(buffer, file.mimetype, file.fileName);
          },
        };

        // Contas novas chegam como @lid: o número real vem em senderPn.
        const pnJid = remoteJid.endsWith('@lid') ? m.key.senderPn || remoteJid : remoteJid;
        const phone = pnJid.replace(/[:@].+$/, '');
        try {
          await handleInboundMessage({
            phone,
            name: m.pushName,
            text: body,
            media,
            waId: m.key.id,
            send: async (text) => {
              if (sock && status === 'connected') await sock.sendMessage(remoteJid, { text });
            },
          });
        } catch (err) {
          console.error('[baileys] erro ao processar mensagem:', err?.message || err);
        }
      }
    });
  } catch (err) {
    status = 'disconnected';
    lastError = err.message;
  }

  return getWhatsAppStatus();
}

export async function disconnectWhatsApp(wipeSession = false) {
  manualStop = true;
  try {
    if (sock) {
      await sock.logout().catch(() => {});
      sock.end(undefined);
    }
  } catch {}
  sock = null;
  status = 'disconnected';
  qrDataUrl = null;
  connectedUser = null;
  if (wipeSession && fs.existsSync(AUTH_DIR)) {
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  }
  return getWhatsAppStatus();
}

export async function sendWhatsAppText(phone, text) {
  const clean = String(phone || '').replace(/\D/g, '');
  if (!sock || status !== 'connected') {
    return { sentViaWhatsApp: false, reason: 'WhatsApp não conectado (salvo na inbox local).' };
  }
  try {
    await sock.sendMessage(`${clean}@s.whatsapp.net`, { text });
    return { sentViaWhatsApp: true };
  } catch (err) {
    return { sentViaWhatsApp: false, reason: err.message };
  }
}

export async function sendWhatsAppMedia(phone, buffer, media, caption = '') {
  if (!sock || status !== 'connected') return { sent: false, reason: 'WhatsApp não conectado.' };
  const jid = `${String(phone).replace(/\D/g, '')}@s.whatsapp.net`;
  const payload =
    media.type === 'image' ? { image: buffer, caption }
    : media.type === 'video' ? { video: buffer, caption }
    : media.type === 'audio' ? { audio: buffer, mimetype: media.mime }
    : { document: buffer, mimetype: media.mime, fileName: media.name, caption };
  try {
    await sock.sendMessage(jid, payload);
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: err?.message || 'Falha ao enviar o arquivo.' };
  }
}

export async function sendWhatsAppAudio(phone, filePath) {
  const clean = String(phone || '').replace(/\D/g, '');
  if (!sock || status !== 'connected') {
    return { sentViaWhatsApp: false, reason: 'WhatsApp não conectado (áudio salvo na conversa local).' };
  }
  try {
    const buf = fs.readFileSync(filePath);
    await sock.sendMessage(`${clean}@s.whatsapp.net`, {
      audio: buf,
      mimetype: 'audio/mpeg',
      ptt: true,
    });
    return { sentViaWhatsApp: true };
  } catch (err) {
    return { sentViaWhatsApp: false, reason: err.message };
  }
}
