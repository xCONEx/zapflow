// Anexos das conversas. Os nomes no disco são sempre gerados aqui.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testing = process.env.NODE_ENV === 'test' && process.env.ZAPFLOW_TEST_MEMORY === '1';
export const MEDIA_DIR = testing
  ? fs.mkdtempSync(path.join(os.tmpdir(), 'zapflow-media-'))
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'media');

export const MAX_INBOUND = 25 * 1024 * 1024;
export const MAX_OUTBOUND = 7 * 1024 * 1024; // o corpo JSON aceita 10 MB e o base64 cresce um terço

// Só estes abrem dentro do navegador. O resto (HTML, SVG...) é sempre baixado.
const INLINE = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/webm': 'webm',
  'video/mp4': 'mp4', 'video/webm': 'webm',
};
export const LABELS = { image: '[Imagem]', audio: '[Áudio]', video: '[Vídeo]', document: '[Documento]' };

export const baseMime = (mime) => String(mime || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
export const isInline = (mime) => Boolean(INLINE[baseMime(mime)]);
export const kindOf = (mime) => (isInline(mime) ? baseMime(mime).split('/')[0] : 'document');

export function saveMedia(buffer, mime, name = '') {
  if (!buffer?.length) throw new Error('Arquivo vazio.');
  if (buffer.length > MAX_INBOUND) throw new Error('Arquivo grande demais.');
  const clean = baseMime(mime);
  const safeName = path.basename(String(name || '')).replace(/[^\p{L}\p{N}. _()-]/gu, '').slice(0, 120);
  const ext = INLINE[clean] || path.extname(safeName).slice(1).replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin';
  const file = `att_${crypto.randomBytes(12).toString('hex')}.${ext}`;
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  fs.writeFileSync(path.join(MEDIA_DIR, file), buffer);
  return { file, type: kindOf(clean), mime: clean, name: safeName || `arquivo.${ext}`, size: buffer.length };
}

export const mediaPath = (file) => path.join(MEDIA_DIR, path.basename(String(file)));
