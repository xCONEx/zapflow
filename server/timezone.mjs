// Horários "de parede" (YYYY-MM-DDTHH:mm) valem no fuso configurado, não no fuso do servidor.
const pad = (n) => String(n).padStart(2, '0');

export function msToWall(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${pad(p.hour)}:${p.minute}`;
}

export function wallToMs(wall, timeZone) {
  const asUtc = Date.parse(`${wall}Z`);
  if (Number.isNaN(asUtc)) return NaN;
  const offset = (ms) => Date.parse(`${msToWall(ms, timeZone)}:00Z`) - Math.floor(ms / 60000) * 60000;
  const first = asUtc - offset(asUtc);
  return asUtc - offset(first); // segunda passada cobre a virada de horário de verão
}
