import assert from 'node:assert/strict';
import { msToWall, wallToMs } from '../server/timezone.mjs';

for (const [tz, utc] of [['America/Sao_Paulo', '18:00'], ['America/Cuiaba', '19:00'], ['UTC', '15:00']]) {
  const ms = wallToMs('2026-12-03T15:00:00', tz);
  assert.equal(new Date(ms).toISOString().slice(11, 16), utc, tz);
  assert.equal(msToWall(ms, tz), '2026-12-03T15:00', tz);
}
console.log('ok horários seguem o fuso configurado');
