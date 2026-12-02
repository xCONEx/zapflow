// Aplica a restauração pedida na tela. Roda antes de o banco ser aberto.
import fs from 'node:fs';
import path from 'node:path';

export const BACKUP_NAME = /^zf-\d{8}-\d{6}(-\d+)?$/;
const PARTS = ['.secret.key', 'media', 'audio'];

export function applyPendingRestore(dataDir) {
  const marker = path.join(dataDir, 'restore-pending.txt');
  if (!fs.existsSync(marker)) return null;
  const name = fs.readFileSync(marker, 'utf8').trim();
  fs.rmSync(marker);
  const source = path.join(dataDir, 'backups', name);
  if (!BACKUP_NAME.test(name) || !fs.existsSync(path.join(source, 'crm.sqlite'))) return null;

  // O estado atual é guardado antes, para a restauração poder ser desfeita.
  const aside = path.join(dataDir, `antes-da-restauracao-${Date.now()}`);
  fs.mkdirSync(aside);
  for (const file of ['crm.sqlite', 'crm.sqlite-wal', 'crm.sqlite-shm']) {
    const current = path.join(dataDir, file);
    if (fs.existsSync(current)) fs.renameSync(current, path.join(aside, file));
  }
  fs.copyFileSync(path.join(source, 'crm.sqlite'), path.join(dataDir, 'crm.sqlite'));
  for (const part of PARTS) {
    const from = path.join(source, part);
    if (!fs.existsSync(from)) continue;
    const to = path.join(dataDir, part);
    if (fs.existsSync(to)) fs.cpSync(to, path.join(aside, part), { recursive: true });
    fs.cpSync(from, to, { recursive: true, force: true });
  }
  return name;
}
