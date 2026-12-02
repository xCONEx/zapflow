// Roda todos os scripts/test-*.mjs, cada um com banco em memória.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('.', import.meta.url));
let failed = 0;
for (const file of readdirSync(dir).filter((f) => /^test-.*\.mjs$/.test(f)).sort()) {
  const out = spawnSync(process.execPath, [dir + file], {
    env: { ...process.env, NODE_ENV: 'test', ZAPFLOW_TEST_MEMORY: '1' },
    encoding: 'utf8',
    timeout: 120000,
  });
  const ok = out.status === 0;
  console.log(`${ok ? 'ok    ' : 'FALHOU'} ${file}`);
  if (!ok) {
    failed += 1;
    console.log(`${out.stdout}${out.stderr}`.split('\n').slice(-20).join('\n'));
  }
}
process.exit(failed ? 1 : 0);
