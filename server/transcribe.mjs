// Transcrição dos áudios recebidos no WhatsApp, usando o provedor configurado em
// Conexões → Transcrição. Groq e OpenAI usam a mesma API (/audio/transcriptions).
import { getSetting } from './db.mjs';
import { getDecryptedConnectionConfig } from './garimpo-system.mjs';

const PROVIDERS = {
  groq: { url: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3-turbo' },
  openai: { url: 'https://api.openai.com/v1/audio/transcriptions', model: 'gpt-4o-mini-transcribe' },
};

/** Provedor de transcrição ativo e suportado, ou null. */
export function getTranscriptionConfig() {
  const store = getSetting('garimpo_connections', {}) || {};
  const candidates = [store.active?.transcricao, ...Object.keys(store.providers?.transcricao || {})];
  for (const provider of candidates) {
    if (!PROVIDERS[provider]) continue;
    const cfg = getDecryptedConnectionConfig('transcricao', provider);
    if (cfg.chave) return { provider, chave: cfg.chave, modelo: cfg.modelo || '' };
  }
  return null;
}

/**
 * Áudio → texto em português. Devolve null se não houver provedor de transcrição configurado.
 * @param {Buffer} buffer
 * @param {string} mimetype ex.: 'audio/ogg; codecs=opus' (nota de voz do WhatsApp)
 */
export async function transcribeAudio(buffer, mimetype = 'audio/ogg', config = getTranscriptionConfig(), fetchImpl = fetch) {
  if (!config) return null;
  const p = PROVIDERS[config.provider];
  if (!p) return null;
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimetype.split(';')[0] }), 'audio.ogg');
  form.append('model', config.modelo || p.model);
  form.append('language', 'pt');
  const res = await fetchImpl(p.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.chave}` },
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Transcrição (${config.provider}) respondeu ${res.status}`);
  const json = await res.json();
  return String(json.text || '').trim() || null;
}
