// Cópia diária de banco, chave de criptografia, mídias e áudios em data/backups/.
// A sessão do WhatsApp fica de fora: restaurar uma sessão antiga costuma quebrá-la.
import fs from 'node:fs';
import path from 'node:path';
import { BACKUP_NAME } from './restore.mjs';

const KEEP = 7;
const DAY = 24 * 60 * 60 * 1000;
const pad = (n) => String(n).padStart(2, '0');
const root = (dataDir) => path.join(dataDir, 'backups');

export function listBackups(dataDir) {
  if (!fs.existsSync(root(dataDir))) return [];
  return fs
    .readdirSync(root(dataDir))
    .filter((name) => BACKUP_NAME.test(name) && fs.existsSync(path.join(root(dataDir), name, 'crm.sqlite')))
    .map((name) => {
      const stat = fs.statSync(path.join(root(dataDir), name, 'crm.sqlite'));
      return { name, createdAt: stat.mtime.toISOString(), dbBytes: stat.size };
    })
    .sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }));
}

export function createBackup(db, dataDir, now = new Date()) {
  const stamp = `zf-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  let name = stamp;
  for (let i = 2; fs.existsSync(path.join(root(dataDir), name)); i++) name = `${stamp}-${i}`;
  const target = path.join(root(dataDir), name);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  db.exec(`VACUUM INTO '${path.join(target, 'crm.sqlite').replaceAll("'", "''")}'`);
  for (const part of ['.secret.key', 'media', 'audio']) {
    const from = path.join(dataDir, part);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(target, part), { recursive: true });
  }
  for (const old of listBackups(dataDir).slice(KEEP)) fs.rmSync(path.join(root(dataDir), old.name), { recursive: true, force: true });
  return name;
}

export function scheduleRestore(dataDir, name) {
  if (!listBackups(dataDir).some((b) => b.name === name)) return false;
  fs.writeFileSync(path.join(dataDir, 'restore-pending.txt'), name);
  return true;
}

export function registerBackups(app, { db, dataDir, automatic }) {
  // Rotas só do dono: o middleware bloqueia os demais usuários.
  app.get('/api/backups', (_req, res) => res.json({ backups: listBackups(dataDir), folder: root(dataDir) }));
  app.post('/api/backups', (_req, res) => {
    try {
      res.json({ ok: true, name: createBackup(db, dataDir) });
    } catch (err) {
      res.status(500).json({ error: `Falha no backup: ${err.message}` });
    }
  });
  app.post('/api/backups/:name/restore', (req, res) => {
    if (!scheduleRestore(dataDir, req.params.name)) return res.status(404).json({ error: 'Backup não encontrado.' });
    return res.json({ ok: true, message: 'Encerre e abra o ZapFlow para concluir a restauração.' });
  });

  if (!automatic) return;
  const daily = () => {
    try {
      const last = listBackups(dataDir)[0];
      if (!last || Date.now() - Date.parse(last.createdAt) >= DAY) createBackup(db, dataDir);
    } catch (err) {
      console.error('[backup]', err.message);
    }
  };
  setTimeout(daily, 5000).unref();
  setInterval(daily, 60 * 60 * 1000).unref();
}
