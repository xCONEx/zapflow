import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import makeWASocket, { DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion, downloadMediaMessage } from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { handleInboundMessage, recordOutgoingFromPhone } from './inbound.mjs';
import { transcribeAudio } from './transcribe.mjs';
import { db } from './db.mjs';

// Conversa @lid sem o número real (senderPn): o contato fica com os dígitos do LID e a resposta
// tem que ir para o JID @lid, não para "<dígitos>@s.whatsapp.net" (que é outro número ou nenhum).
db.exec('CREATE TABLE IF NOT EXISTS wa_jids (phone TEXT PRIMARY KEY, jid TEXT NOT NULL, updated_at TEXT NOT NULL)');

export function rememberJid(phone, jid) {
  db.prepare('INSERT INTO wa_jids (phone, jid, updated_at) VALUES (?, ?, ?) ON CONFLICT(phone) DO UPDATE SET jid = excluded.jid, updated_at = excluded.updated_at').run(
    phone,
    jid,
    new Date().toISOString()
  );
}

export function jidForPhone(phone) {
  const clean = String(phone || '').replace(/\D/g, '');
  return db.prepare('SELECT jid FROM wa_jids WHERE phone = ?').get(clean)?.jid || `${clean}@s.whatsapp.net`;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUTH_DIR = path.resolve(__dirname, '..', 'data', 'baileys-auth');
const MEDIA_DIR = path.resolve(__dirname, '..', 'data', 'media'); // servido em /api/media

const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const EXT = { 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf', 'video/mp4': 'mp4' };

/**
 * O tipo que o remetente declara não vale nada: qualquer um manda um HTML dizendo que é PDF.
 * Confere os primeiros bytes. Se não bate com o tipo declarado, o arquivo vira .bin (só download).
 */
const MAGIC = {
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  webp: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  pdf: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  ogg: (b) => b.subarray(0, 4).toString('latin1') === 'OggS',
  mp3: (b) => b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
  m4a: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp',
};

export function safeMediaExt(mimetype, buffer) {
  const ext = EXT[String(mimetype || '').split(';')[0].trim().toLowerCase()];
  if (!ext || !buffer || buffer.length < 12) return 'bin';
  return MAGIC[ext](buffer) ? ext : 'bin';
}

/** Lê o download com limite real de bytes: o tamanho declarado na mensagem pode ser mentira. */
async function readCapped(stream, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > max) {
      stream.destroy?.();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Áudio, imagem e documento recebidos: salva o arquivo e devolve o texto e o meta da mensagem.
 * Áudio é transcrito se houver provedor em Conexões → Transcrição. Devolve null se não for mídia.
 */
export async function readIncomingMedia(m, { download = downloadMediaMessage, mediaDir = MEDIA_DIR } = {}) {
  const msg = m.message;
  const doc = msg.documentMessage || msg.documentWithCaptionMessage?.message?.documentMessage;
  const kind = msg.audioMessage ? 'audio' : msg.imageMessage ? 'image' : doc ? 'document' : null;
  if (!kind) return null;
  const part = msg.audioMessage || msg.imageMessage || doc;
  const mimetype = String(part.mimetype || '');
  // Arquivo grande demais não é baixado (vai inteiro para a memória): fica o aviso na conversa.
  const size = Number(part.fileLength?.toString?.() ?? part.fileLength ?? 0);
  if (size > MAX_MEDIA_BYTES) {
    const mb = Math.round(size / 1048576);
    return { text: `📎 ${part.fileName || 'Arquivo'} (${mb} MB): grande demais, veja no celular`, hasText: false, meta: {} };
  }
  const buffer = await readCapped(await download(m, 'stream', {}), MAX_MEDIA_BYTES);
  const fileName = String(part.fileName || '').replace(/[\u0000-\u001f]/g, '').slice(0, 120);
  if (!buffer) return { text: `📎 ${fileName || 'Arquivo'}: grande demais, veja no celular`, hasText: false, meta: {} };
  const KIND_EXT = { image: ['jpg', 'png', 'webp'], audio: ['ogg', 'mp3', 'm4a'], document: ['pdf', 'jpg', 'png', 'webp'] };
  let ext = safeMediaExt(mimetype, buffer);
  if (!KIND_EXT[kind].includes(ext)) ext = 'bin';
  fs.mkdirSync(mediaDir, { recursive: true });
  const file = `wa_${String(m.key.id).replace(/[^\w-]/g, '').slice(0, 80) || Date.now()}.${ext}`;
  fs.writeFileSync(path.join(mediaDir, file), buffer);
  const url = `/api/media/${file}`;
  const caption = String(part.caption || '').trim().slice(0, 4000);

  // Arquivo que não é o que diz ser (ex.: HTML fingindo ser foto ou áudio): nunca é exibido, só baixado.
  if (ext === 'bin') {
    return { text: caption || `📄 ${fileName || 'Arquivo recebido'} (formato não confirmado)`, hasText: Boolean(caption), meta: { fileUrl: url, fileName, unverified: true } };
  }

  if (kind === 'audio') {
    let transcription = null;
    try {
      transcription = await transcribeAudio(buffer, mimetype);
    } catch (err) {
      console.error('[baileys] falha ao transcrever áudio:', err?.message || err);
    }
    return { text: transcription || '🎤 Áudio recebido (sem transcrição)', hasText: Boolean(transcription), meta: { audioUrl: url, transcription } };
  }
  if (kind === 'image') return { text: caption || '📷 Imagem recebida', hasText: Boolean(caption), meta: { imageUrl: url, caption } };
  return { text: caption || `📄 ${fileName || 'Documento recebido'}`, hasText: Boolean(caption), meta: { fileUrl: url, fileName } };
}

let sock = null;
let status = 'disconnected'; // 'disconnected' | 'connecting' | 'qr' | 'connected'
let qrDataUrl = null;
let connectedUser = null;
let lastError = null;
let reconnectTries = 0;
let manualStop = false;

// Fila de envio: o WhatsApp bane número que dispara várias mensagens no mesmo segundo, sem
// "digitando...". Aqui sai uma mensagem por vez, com "digitando..." proporcional ao texto e
// um intervalo variável entre uma e outra.
const SEND_GAP_MS = 1200; // intervalo mínimo entre duas mensagens
const SEND_GAP_JITTER_MS = 800; // + até isso, aleatório
const TYPING_MS_PER_CHAR = 35;
const TYPING_MAX_MS = 4000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Executa as tarefas uma de cada vez, esperando gap() depois de cada uma. Uma falha não trava a fila. */
export function createSendQueue(gap = () => SEND_GAP_MS + Math.random() * SEND_GAP_JITTER_MS) {
  let tail = Promise.resolve();
  return (task) => {
    const run = tail.then(task);
    tail = run.catch(() => {}).then(() => sleep(gap()));
    return run;
  };
}
// Uma fila por conversa: mensagens para o mesmo contato saem uma de cada vez, mas um cliente
// não espera a fila de outro.
const queues = new Map();
function enqueueSend(jid, task) {
  if (!queues.has(jid)) {
    if (queues.size > 500) queues.delete(queues.keys().next().value);
    queues.set(jid, createSendQueue());
  }
  return queues.get(jid)(task);
}

// Ids das mensagens que o próprio ZapFlow enviou: elas voltam no messages.upsert como fromMe
// e não podem ser salvas de novo como "enviadas pelo celular". (Depois de reiniciar, o waId
// gravado na mensagem cobre o mesmo caso.)
const sentByZapFlow = new Set();
function rememberSent(result) {
  const id = result?.key?.id;
  if (!id) return;
  sentByZapFlow.add(id);
  if (sentByZapFlow.size > 1000) sentByZapFlow.delete(sentByZapFlow.values().next().value);
}

/**
 * textLength < 0: sem simular digitação (mensagem escrita por uma pessoa).
 * presence 'recording' mostra "gravando áudio..." em vez de "digitando...".
 */
function humanSend(jid, content, textLength = 0, presence = 'composing') {
  return enqueueSend(jid, async () => {
    if (!sock || status !== 'connected') throw new Error('WhatsApp não conectado (salvo na inbox local).');
    if (textLength >= 0) {
      try {
        await sock.sendPresenceUpdate(presence, jid);
      } catch {}
      await sleep(Math.min(TYPING_MAX_MS, 500 + textLength * TYPING_MS_PER_CHAR));
      try {
        await sock.sendPresenceUpdate('paused', jid);
      } catch {}
    }
    return sock.sendMessage(jid, content);
  });
}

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
      if (type !== 'notify' && type !== 'append') return;
      for (const m of messages) {
        if (!m.message) continue;
        const remoteJid = m.key.remoteJid || '';
        if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') continue;

        // Resposta digitada no celular (ou no WhatsApp Web) pelo atendente: entra na conversa como "human".
        // Só para quem já é contato do CRM: conversa pessoal do número não vira lead.
        if (m.key.fromMe) {
          const outText = m.message.conversation || m.message.extendedTextMessage?.text || '';
          if (!outText.trim() || sentByZapFlow.has(m.key.id)) continue;
          // Em conversa @lid o número do cliente não vem na chave: usa o que já foi visto nas mensagens dele.
          const phone = remoteJid.endsWith('@lid')
            ? db.prepare('SELECT phone FROM wa_jids WHERE jid = ?').get(remoteJid)?.phone
            : remoteJid.replace(/[:@].+$/, '');
          if (!phone) continue;
          try {
            recordOutgoingFromPhone({ phone, text: outText, waId: m.key.id });
          } catch (err) {
            console.error('[baileys] erro ao salvar mensagem enviada pelo celular:', err?.message || err);
          }
          continue;
        }
        if (type !== 'notify') continue;

        let body = m.message.conversation || m.message.extendedTextMessage?.text || '';
        let meta = {};
        let skipAutomation = false;
        if (!body.trim()) {
          // Antes, áudio, imagem sem legenda e documento eram descartados sem deixar rastro.
          let media = null;
          try {
            media = await readIncomingMedia(m);
          } catch (err) {
            console.error('[baileys] falha ao baixar mídia recebida:', err?.message || err);
            media = { text: '📎 Mídia recebida (não foi possível baixar)', hasText: false, meta: {} };
          }
          if (!media) continue;
          body = media.text;
          meta = media.meta;
          skipAutomation = !media.hasText; // sem texto não há o que a IA/regras responderem: fica para o atendente
        }

        // Contas novas chegam como @lid: o número real vem em senderPn.
        const pnJid = remoteJid.endsWith('@lid') ? m.key.senderPn || remoteJid : remoteJid;
        const phone = pnJid.replace(/[:@].+$/, '');
        if (pnJid.endsWith('@lid')) rememberJid(phone, remoteJid);
        try {
          await handleInboundMessage({
            phone,
            name: m.pushName,
            text: body,
            waId: m.key.id,
            meta,
            skipAutomation,
            send: async (text) => {
              if (!sock || status !== 'connected') return { sent: false, reason: 'WhatsApp não conectado (salvo na inbox local).' };
              const sent = await humanSend(remoteJid, { text }, text.length);
              rememberSent(sent);
              return { sent: true, waId: sent?.key?.id || null };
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

// Ao subir o servidor: se há sessão do QR salva, reconecta sem precisar clicar em "Conectar".
export function hasSavedSession() {
  return fs.existsSync(path.join(AUTH_DIR, 'creds.json'));
}

export async function resumeSavedSession() {
  if (!hasSavedSession()) return getWhatsAppStatus();
  return connectWhatsApp();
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

/** @param {{ typing?: boolean }} [opts] typing=false: mensagem escrita por uma pessoa, sai sem simular digitação. */
export async function sendWhatsAppText(phone, text, { typing = true } = {}) {
  const clean = String(phone || '').replace(/\D/g, '');
  if (!sock || status !== 'connected') {
    return { sentViaWhatsApp: false, reason: 'WhatsApp não conectado (salvo na inbox local).' };
  }
  try {
    const sent = await humanSend(jidForPhone(clean), { text }, typing ? String(text).length : -1);
    rememberSent(sent);
    return { sentViaWhatsApp: true, waId: sent?.key?.id || null };
  } catch (err) {
    return { sentViaWhatsApp: false, reason: err.message };
  }
}

export async function sendWhatsAppMedia(phone, buffer, media, caption = '') {
  if (!sock || status !== 'connected') return { sent: false, reason: 'WhatsApp não conectado.' };
  const content =
    media.type === 'image' ? { image: buffer, caption }
    : media.type === 'video' ? { video: buffer, caption }
    : media.type === 'audio' ? { audio: buffer, mimetype: media.mime }
    : { document: buffer, mimetype: media.mime, fileName: media.name, caption };
  try {
    const sent = await humanSend(jidForPhone(phone), content, -1);
    rememberSent(sent);
    return { sent: true, waId: sent?.key?.id || null };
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
    const sent = await humanSend(jidForPhone(clean), {
      audio: buf,
      mimetype: 'audio/mpeg',
      ptt: true,
    }, 40, 'recording');
    rememberSent(sent);
    return { sentViaWhatsApp: true, waId: sent?.key?.id || null };
  } catch (err) {
    return { sentViaWhatsApp: false, reason: err.message };
  }
}
