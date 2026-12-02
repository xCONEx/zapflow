/**
 * Áudio/imagem recebidos: entram na conversa com o arquivo, e o áudio é transcrito
 * pelo provedor de Conexões → Transcrição (Groq ou OpenAI).
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-whatsapp-midia-recebida.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db, setSetting } = await import('../server/db.mjs');
const { handleInboundMessage } = await import('../server/inbound.mjs');
const { transcribeAudio, getTranscriptionConfig } = await import('../server/transcribe.mjs');
setSetting('ai_config', { provider: 'openai', apiKey: '', autoReply: true });

// 1) Sem provedor configurado, não transcreve (e não chama ninguém).
assert.equal(getTranscriptionConfig(), null);
assert.equal(await transcribeAudio(Buffer.from('x')), null);

// 2) Com Groq: manda o áudio para /audio/transcriptions com a chave e o modelo, e devolve o texto.
let pedido;
const fakeFetch = async (url, init) => {
  pedido = { url, auth: init.headers.Authorization, model: init.body.get('model'), lang: init.body.get('language'), file: init.body.get('file') };
  return new Response(JSON.stringify({ text: ' quero dois bolos para sábado ' }), { status: 200 });
};
const texto = await transcribeAudio(Buffer.from('OggS...'), 'audio/ogg; codecs=opus', { provider: 'groq', chave: 'gsk_teste', modelo: '' }, fakeFetch);
assert.equal(texto, 'quero dois bolos para sábado');
assert.equal(pedido.url, 'https://api.groq.com/openai/v1/audio/transcriptions');
assert.equal(pedido.auth, 'Bearer gsk_teste');
assert.equal(pedido.model, 'whisper-large-v3-turbo');
assert.equal(pedido.lang, 'pt');
assert.equal(pedido.file.type, 'audio/ogg');

// 3) Mídia sem texto fica salva com o arquivo e não dispara resposta automática.
const enviados = [];
await handleInboundMessage({
  phone: '5566900000070',
  name: 'Lu',
  text: '🎤 Áudio recebido (sem transcrição)',
  waId: 'wamid.AUD1',
  meta: { audioUrl: '/api/media/wa_AUD1.ogg', transcription: null },
  skipAutomation: true,
  send: async (t) => (enviados.push(t), { sent: true }),
});
const msg = db.prepare("SELECT m.meta_json FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE c.phone = '5566900000070'").get();
assert.equal(JSON.parse(msg.meta_json).audioUrl, '/api/media/wa_AUD1.ogg', 'o áudio fica tocável na conversa');
assert.equal(enviados.length, 0, 'sem texto, nada responde automaticamente');

console.log('✅ Mídia recebida e transcrição de áudio.');
