// Multiempresa: um número pode atender várias empresas e o cadastro do cliente é compartilhado.
// Cada mensagem carrega a empresa dona dela; contact_routing diz quem atende o contato agora.
import path from 'node:path';
import { db, getSetting, uid, DB_PATH } from './db.mjs';
import { hashPassword, validatePasswordStrength } from './auth-security.mjs';
import { saveMedia, mediaPath, isInline, baseMime, LABELS, MAX_OUTBOUND } from './media.mjs';
import { pauseAutomation } from './inbound.mjs';
import path_ from 'node:path';
import { fileURLToPath } from 'node:url';

const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000; // atendimento parado há mais que isso pergunta de novo
const ASK_AGAIN_MS = 24 * 60 * 60 * 1000;

db.exec(`
  CREATE TABLE IF NOT EXISTS companies (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    keywords TEXT NOT NULL DEFAULT '',
    about TEXT NOT NULL DEFAULT '',
    tone TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS company_members (
    user_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    PRIMARY KEY (user_id, company_id)
  );
  CREATE TABLE IF NOT EXISTS inbox_reads (
    user_id TEXT NOT NULL,
    contact_id TEXT NOT NULL,
    company_key TEXT NOT NULL,
    last_rowid INTEGER NOT NULL,
    PRIMARY KEY (user_id, contact_id, company_key)
  );
  CREATE TABLE IF NOT EXISTS contact_routing (
    contact_id TEXT PRIMARY KEY,
    company_id TEXT,
    asked_at TEXT,
    options_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  );
`);
try { db.exec('ALTER TABLE messages ADD COLUMN company_id TEXT'); } catch {}
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_messages_company ON messages(company_id, contact_id, created_at);
  CREATE TRIGGER IF NOT EXISTS trg_messages_company AFTER INSERT ON messages WHEN NEW.company_id IS NULL
  BEGIN
    UPDATE messages SET company_id = (SELECT company_id FROM contact_routing WHERE contact_id = NEW.contact_id)
    WHERE id = NEW.id;
  END;
`);

const nowIso = () => new Date().toISOString();
const DATA = path_.resolve(path_.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const MIME_BY_EXT = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', ogg: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', webm: 'audio/webm', mp4: 'video/mp4', pdf: 'application/pdf' };

// Anexo de uma mensagem: o nosso formato (meta.media) ou o do atendimento padrão (imageUrl, audioUrl...).
function attachmentOf(meta) {
  if (meta.media) return { ...meta.media, path: mediaPath(meta.media.file) };
  const found = [['imageUrl', 'image'], ['audioUrl', 'audio'], ['videoUrl', 'video'], ['fileUrl', 'document']].find(([key]) => meta[key]);
  if (!found) return null;
  const url = String(meta[found[0]]);
  const file = path_.basename(url);
  const mime = MIME_BY_EXT[path_.extname(file).slice(1)] || 'application/octet-stream';
  const dir = url.startsWith('/api/audio/') ? 'audio' : 'media';
  return { type: found[1], mime, name: meta.fileName || file, path: dir === 'media' ? mediaPath(file) : path_.join(DATA, dir, file) };
}
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim();

export const activeCompanies = () => db.prepare('SELECT * FROM companies WHERE active = 1 ORDER BY created_at, rowid').all();
export const isMultiCompany = () => activeCompanies().length > 1;
export const getCompany = (id) => (id ? db.prepare('SELECT * FROM companies WHERE id = ?').get(id) : null);
export const getRouting = (contactId) => db.prepare('SELECT * FROM contact_routing WHERE contact_id = ?').get(contactId);

function ensureDefaultCompany() {
  const first = db.prepare('SELECT * FROM companies ORDER BY created_at, rowid LIMIT 1').get();
  if (first) return first;
  const name = String(getSetting('company_profile', null)?.companyName || '').trim() || 'Minha Empresa';
  db.prepare('INSERT INTO companies (id, name, created_at) VALUES (?, ?, ?)').run(uid('emp'), name, nowIso());
  return ensureDefaultCompany();
}

// Antes de existir a segunda empresa, todo o histórico pertence à empresa padrão.
function adoptHistory(companyId) {
  db.prepare('UPDATE messages SET company_id = ? WHERE company_id IS NULL').run(companyId);
  db.prepare(
    `INSERT OR IGNORE INTO contact_routing (contact_id, company_id, updated_at)
     SELECT id, ?, COALESCE(last_message_at, created_at) FROM contacts`
  ).run(companyId);
}

function setRouting(contactId, companyId, { asked = null, options = [] } = {}) {
  db.prepare(
    `INSERT INTO contact_routing (contact_id, company_id, asked_at, options_json, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(contact_id) DO UPDATE SET company_id = excluded.company_id, asked_at = excluded.asked_at,
       options_json = excluded.options_json, updated_at = excluded.updated_at`
  ).run(contactId, companyId, asked, JSON.stringify(options), nowIso());
}

// Mensagens que esperavam na triagem passam para a empresa escolhida.
function assign(contactId, companyId) {
  setRouting(contactId, companyId);
  db.prepare('UPDATE messages SET company_id = ? WHERE contact_id = ? AND company_id IS NULL').run(companyId, contactId);
  return { companyId };
}

/**
 * Decide a empresa de uma mensagem recebida. Chamar ANTES de gravar a mensagem.
 * Retorna { companyId } ou { companyId: null, ask? } quando ainda falta escolher.
 */
export function routeInbound(contactId, text) {
  const companies = activeCompanies();
  if (companies.length <= 1) return assign(contactId, (companies[0] || ensureDefaultCompany()).id);

  const current = getRouting(contactId);
  const isActive = (id) => companies.some((c) => c.id === id);
  if (current?.company_id && isActive(current.company_id) && Date.now() - Date.parse(current.updated_at) < SESSION_IDLE_MS) {
    setRouting(contactId, current.company_id);
    return { companyId: current.company_id };
  }

  const words = ` ${fold(text).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const hits = companies.filter((c) =>
    c.keywords.split(',').map((k) => fold(k).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).filter(Boolean).some((k) => words.includes(` ${k} `))
  );
  if (hits.length === 1) return assign(contactId, hits[0].id);

  const waiting = current && !current.company_id && current.asked_at;
  if (waiting) {
    const options = JSON.parse(current.options_json || '[]');
    const answer = fold(text).replace(/[.)!]+$/, '');
    const picked = /^\d+$/.test(answer) ? options[Number(answer) - 1] : companies.find((c) => fold(c.name) === answer)?.id;
    if (picked && isActive(picked)) return assign(contactId, picked);
    if (Date.now() - Date.parse(current.asked_at) < ASK_AGAIN_MS) return { companyId: null };
  }

  setRouting(contactId, null, { asked: nowIso(), options: companies.map((c) => c.id) });
  const menu = companies.map((c, i) => `${i + 1} - ${c.name}`).join('\n');
  return { companyId: null, ask: `Olá! Com qual empresa você quer falar? Responda com o número:\n${menu}` };
}

function allowedCompanies(user) {
  if (user.role === 'admin') return activeCompanies();
  return db
    .prepare(
      `SELECT c.* FROM companies c JOIN company_members m ON m.company_id = c.id
       WHERE m.user_id = ? AND c.active = 1 ORDER BY c.created_at, c.rowid`
    )
    .all(user.id);
}

function listConversations(userId, companyIds, includeTriage) {
  const where = [];
  if (companyIds.length) where.push(`m.company_id IN (${companyIds.map(() => '?').join(',')})`);
  if (includeTriage) where.push('m.company_id IS NULL');
  if (!where.length) return [];
  // SQLite devolve body/sender da linha que tem o MAX(created_at).
  return db
    .prepare(
      `SELECT m.contact_id AS contactId, c.name, c.phone, m.company_id AS companyId,
              m.body AS lastBody, m.sender AS lastSender, MAX(m.created_at) AS lastAt
       FROM messages m JOIN contacts c ON c.id = m.contact_id
       WHERE ${where.join(' OR ')}
       GROUP BY m.contact_id, m.company_id ORDER BY lastAt DESC LIMIT 300`
    )
    .all(...companyIds)
    .map((row) => ({
      ...row,
      currentCompanyId: getRouting(row.contactId)?.company_id || null,
      unread: db
        .prepare(
          `SELECT COUNT(*) AS n FROM messages WHERE contact_id = ? AND company_id IS ? AND sender = 'client'
           AND rowid > COALESCE((SELECT last_rowid FROM inbox_reads WHERE user_id = ? AND contact_id = ? AND company_key = ?), 0)`
        )
        .get(row.contactId, row.companyId, userId, row.contactId, row.companyId || '').n,
    }));
}

const fail = (res, status, error) => res.status(status).json({ error });

/** Reserva o atendimento para a empresa, a menos que outra esteja atendendo agora. */
export function claimRouting(contactId, companyId) {
  const current = getRouting(contactId);
  if (current?.company_id && current.company_id !== companyId && Date.now() - Date.parse(current.updated_at) < SESSION_IDLE_MS) return false;
  setRouting(contactId, companyId);
  return true;
}

export function registerCompanyRoutes(app, { sendText, sendMedia }) {
  // Atendimento: dono e equipe, sempre limitado às empresas do usuário.
  const access = (req, res, companyId) => {
    if (!req.authUser) return fail(res, 401, 'Entre com seu usuário.') && false;
    const isOwner = req.authUser.role === 'admin';
    const ok = companyId ? allowedCompanies(req.authUser).some((c) => c.id === companyId) : isOwner;
    if (!ok) fail(res, 403, 'Sem acesso a esta empresa.');
    return ok;
  };
  const hasConversation = (contactId, companyId) =>
    Boolean(
      db.prepare('SELECT 1 FROM messages WHERE contact_id = ? AND company_id IS ? LIMIT 1').get(contactId, companyId) ||
        getRouting(contactId)?.company_id === companyId
    );

  app.get('/api/company-inbox', (req, res) => {
    if (!req.authUser) return fail(res, 401, 'Entre com seu usuário.');
    const mine = allowedCompanies(req.authUser);
    const isOwner = req.authUser.role === 'admin';
    return res.json({
      isOwner,
      companies: mine.map((c) => ({ id: c.id, name: c.name })),
      // destinos de transferência: só nomes
      allCompanies: activeCompanies().map((c) => ({ id: c.id, name: c.name })),
      conversations: listConversations(req.authUser.id, mine.map((c) => c.id), isOwner),
    });
  });

  app.get('/api/company-inbox/messages', (req, res) => {
    const contactId = String(req.query.contact || '');
    const companyId = String(req.query.company || '') || null;
    if (!access(req, res, companyId)) return;
    const rows = db
      .prepare(
        `SELECT rowid AS seq, id, sender, agent_name, body, meta_json, created_at FROM messages
         WHERE contact_id = ? AND company_id IS ? ORDER BY created_at, rowid`
      )
      .all(contactId, companyId);
    if (rows.length) {
      db.prepare(
        `INSERT INTO inbox_reads (user_id, contact_id, company_key, last_rowid) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, contact_id, company_key) DO UPDATE SET last_rowid = excluded.last_rowid`
      ).run(req.authUser.id, contactId, companyId || '', Math.max(...rows.map((r) => r.seq)));
    }
    return res.json({
      messages: rows.map(({ meta_json, seq, ...row }) => {
        const meta = JSON.parse(meta_json || '{}');
        const found = attachmentOf(meta);
        const media = found && { type: found.type, name: found.name, url: `/api/company-inbox/media/${row.id}` };
        return { ...row, media: media || null, mediaError: meta.mediaError || null };
      }),
    });
  });

  // O arquivo só sai para quem tem acesso à empresa dona da mensagem.
  app.get('/api/company-inbox/media/:id', (req, res) => {
    const row = db.prepare('SELECT company_id, meta_json FROM messages WHERE id = ?').get(req.params.id);
    const media = row && attachmentOf(JSON.parse(row.meta_json || '{}'));
    if (!media) return fail(res, 404, 'Arquivo não encontrado.');
    if (!access(req, res, row.company_id)) return;
    res.setHeader('Content-Type', isInline(media.mime) ? media.mime : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${isInline(media.mime) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(media.name)}`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.sendFile(media.path, { dotfiles: 'allow' }, (err) => err && !res.headersSent && fail(res, 404, 'Arquivo não encontrado.'));
  });

  app.post('/api/company-inbox/send', async (req, res) => {
    const { contactId, companyId } = req.body || {};
    const text = String(req.body?.text || '').trim();
    if (!companyId) return fail(res, 400, 'Escolha a empresa antes de responder.');
    if (!access(req, res, companyId)) return;
    const contact = db.prepare('SELECT id, phone FROM contacts WHERE id = ?').get(String(contactId || ''));
    if (!contact || !hasConversation(contact.id, companyId)) return fail(res, 404, 'Conversa não encontrada nesta empresa.');
    let attachment = null;
    const upload = req.body?.attachment;
    if (upload) {
      const match = String(upload.dataUrl || '').match(/^data:([^,]*?);base64,(.+)$/s);
      if (!match) return fail(res, 400, 'Anexo inválido.');
      const buffer = Buffer.from(match[2], 'base64');
      if (!buffer.length || buffer.length > MAX_OUTBOUND) return fail(res, 400, 'O anexo deve ter até 7 MB.');
      attachment = { buffer, mime: baseMime(match[1]), name: upload.name };
    }
    if (!text && !attachment) return fail(res, 400, 'Mensagem vazia.');
    const current = getRouting(contact.id);
    const busy = current?.company_id && current.company_id !== companyId && Date.now() - Date.parse(current.updated_at) < SESSION_IDLE_MS;
    if (busy) return fail(res, 409, 'Este cliente está em atendimento por outra empresa.');
    setRouting(contact.id, companyId);
    const media = attachment && saveMedia(attachment.buffer, attachment.mime, attachment.name);
    let wa = media ? await sendMedia(contact.phone, attachment.buffer, media, text) : await sendText(contact.phone, text);
    // Áudio não leva legenda no WhatsApp: o texto segue separado.
    if (media?.type === 'audio' && text && wa?.sent) wa = await sendText(contact.phone, text);
    const now = nowIso();
    db.prepare(
      "INSERT INTO messages (id, contact_id, sender, agent_name, body, meta_json, created_at, company_id) VALUES (?, ?, 'human', ?, ?, ?, ?, ?)"
    ).run(uid('msg'), contact.id, req.authUser.name, text || LABELS[media.type], JSON.stringify({ ...wa, ...(media ? { media } : {}) }), now, companyId);
    db.prepare('UPDATE contacts SET last_message_at = ? WHERE id = ?').run(now, contact.id);
    pauseAutomation(contact.id); // atendente assumiu: a IA não responde por cima
    return res.json({ ok: true, sent: Boolean(wa?.sent), reason: wa?.reason || null });
  });

  app.post('/api/company-inbox/transfer', (req, res) => {
    const contactId = String(req.body?.contactId || '');
    const from = req.body?.from || null;
    const to = getCompany(String(req.body?.to || ''));
    if (!access(req, res, from)) return;
    if (!to?.active) return fail(res, 400, 'Empresa de destino inválida.');
    if (!hasConversation(contactId, from)) return fail(res, 404, 'Conversa não encontrada.');
    const current = getRouting(contactId)?.company_id || null;
    if (req.authUser.role !== 'admin' && current !== from) return fail(res, 409, 'Este atendimento já não é da sua empresa.');
    assign(contactId, to.id);
    // O histórico anterior continua com a empresa de origem; o destino recebe só o aviso.
    db.prepare("INSERT INTO messages (id, contact_id, sender, agent_name, body, created_at, company_id) VALUES (?, ?, 'system', ?, ?, ?, ?)").run(
      uid('msg'), contactId, req.authUser.name,
      from ? `Atendimento transferido de ${getCompany(from)?.name}.` : 'Atendimento recebido da triagem.',
      nowIso(), to.id
    );
    return res.json({ ok: true });
  });

  // Administração (o middleware já bloqueia quem não é dono).
  const listUsers = () =>
    db.prepare('SELECT id, name, email, role FROM auth_users ORDER BY created_at').all().map((u) => ({
      ...u,
      companyIds: db.prepare('SELECT company_id FROM company_members WHERE user_id = ?').all(u.id).map((r) => r.company_id),
    }));
  const setMemberships = (userId, ids) => {
    db.prepare('DELETE FROM company_members WHERE user_id = ?').run(userId);
    for (const id of new Set(Array.isArray(ids) ? ids : [])) {
      if (getCompany(id)) db.prepare('INSERT INTO company_members (user_id, company_id) VALUES (?, ?)').run(userId, id);
    }
  };
  const fields = (body, base = {}) => ({
    name: String(body?.name ?? base.name ?? '').trim().slice(0, 80),
    keywords: String(body?.keywords ?? base.keywords ?? '').trim().slice(0, 500),
    about: String(body?.about ?? base.about ?? '').trim().slice(0, 1200),
    tone: String(body?.tone ?? base.tone ?? '').trim().slice(0, 300),
  });

  app.get('/api/companies', (_req, res) => {
    ensureDefaultCompany();
    res.json({ companies: db.prepare('SELECT * FROM companies ORDER BY created_at, rowid').all() });
  });

  app.post('/api/companies', (req, res) => {
    const first = ensureDefaultCompany();
    const f = fields(req.body);
    if (!f.name) return fail(res, 400, 'Informe o nome da empresa.');
    if (!isMultiCompany()) {
      if (DB_PATH !== ':memory:') {
        const file = path.join(path.dirname(DB_PATH), `backup-antes-multiempresa-${Date.now()}.sqlite`);
        db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
      }
      adoptHistory(activeCompanies()[0]?.id || first.id);
    }
    const id = uid('emp');
    db.prepare('INSERT INTO companies (id, name, keywords, about, tone, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, f.name, f.keywords, f.about, f.tone, nowIso());
    return res.json({ ok: true, id });
  });

  app.put('/api/companies/:id', (req, res) => {
    const company = getCompany(req.params.id);
    if (!company) return fail(res, 404, 'Empresa não encontrada.');
    const f = fields(req.body, company);
    if (!f.name) return fail(res, 400, 'Informe o nome da empresa.');
    const active = req.body?.active === undefined ? company.active : req.body.active ? 1 : 0;
    if (!active && company.active && activeCompanies().length <= 1) return fail(res, 400, 'Deixe pelo menos uma empresa ativa.');
    db.prepare('UPDATE companies SET name = ?, keywords = ?, about = ?, tone = ?, active = ? WHERE id = ?').run(f.name, f.keywords, f.about, f.tone, active, company.id);
    return res.json({ ok: true });
  });

  app.get('/api/users', (_req, res) => res.json({ users: listUsers() }));

  app.post('/api/users', (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 120);
    const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 160);
    const password = String(req.body?.password || '');
    if (name.length < 2) return fail(res, 400, 'Informe o nome.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, 'E-mail inválido.');
    const weak = validatePasswordStrength(password);
    if (weak) return fail(res, 400, weak);
    if (db.prepare('SELECT 1 FROM auth_users WHERE email = ?').get(email)) return fail(res, 409, 'E-mail já cadastrado.');
    const id = uid('usr');
    const now = nowIso();
    db.prepare("INSERT INTO auth_users (id, name, email, role, password_hash, created_at, updated_at) VALUES (?, ?, ?, 'member', ?, ?, ?)").run(id, name, email, hashPassword(password), now, now);
    setMemberships(id, req.body?.companyIds);
    return res.json({ ok: true, id });
  });

  app.put('/api/users/:id', (req, res) => {
    const user = db.prepare("SELECT id FROM auth_users WHERE id = ? AND role != 'admin'").get(req.params.id);
    if (!user) return fail(res, 404, 'Usuário não encontrado.');
    setMemberships(user.id, req.body?.companyIds);
    return res.json({ ok: true });
  });

  app.delete('/api/users/:id', (req, res) => {
    const user = db.prepare("SELECT id FROM auth_users WHERE id = ? AND role != 'admin'").get(req.params.id);
    if (!user) return fail(res, 404, 'Usuário não encontrado.');
    for (const table of ['company_members', 'auth_sessions']) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(user.id);
    db.prepare('DELETE FROM auth_users WHERE id = ?').run(user.id);
    return res.json({ ok: true });
  });
}
