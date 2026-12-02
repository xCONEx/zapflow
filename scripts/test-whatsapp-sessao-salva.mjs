/**
 * Sem sessão do QR salva, subir o servidor não tenta conectar no WhatsApp.
 * (Com sessão salva, chama o mesmo connectWhatsApp() do botão "Conectar".)
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-whatsapp-sessao-salva.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasSavedSession, resumeSavedSession } from '../server/baileys.mjs';

const creds = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'baileys-auth', 'creds.json');
if (fs.existsSync(creds)) {
  console.log('ℹ Há uma sessão real em data/baileys-auth; teste pulado para não conectar no seu WhatsApp.');
  process.exit(0);
}

assert.equal(hasSavedSession(), false);
const status = await resumeSavedSession();
assert.equal(status.status, 'disconnected', 'sem sessão salva continua desconectado, sem gerar QR');

console.log('✅ Reconexão ao subir só acontece com sessão salva.');
