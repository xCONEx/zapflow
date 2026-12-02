// Roda cada scripts/test-*.mjs num processo próprio, com o banco em memória.
// Uso: npm test
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const files = readdirSync(dir).filter((f) => /^test-.+\.mjs$/.test(f)).sort();
const env = { ...process.env, NODE_ENV: 'test', ZAPFLOW_TEST_MEMORY: '1' };

const failed = files.filter((f) => {
  console.log(`\n▶ ${f}`);
  return spawnSync(process.execPath, [path.join(dir, f)], { env, stdio: 'inherit' }).status !== 0;
});

console.log(`\n${files.length - failed.length}/${files.length} arquivos de teste passaram.`);
if (failed.length) {
  console.log(`Falharam: ${failed.join(', ')}`);
  process.exit(1);
}
