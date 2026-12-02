// Vendas da Cakto, Kiwify e Hotmart, por empresa: autentica, registra na conversa e, se ligado, avisa o comprador.
// Cakto: https://docs.cakto.com.br/conceitos/webhooks · Kiwify: https://docs.kiwify.com.br/api-reference/webhooks/receiving
import crypto from 'node:crypto';
import { db, uid } from './db.mjs';
import { activeCompanies, getCompany, getRouting, claimRouting } from './companies.mjs';
import { encryptSecret, decryptSecret } from './garimpo-system.mjs';

const PROVIDERS = ['cakto', 'kiwify', 'hotmart'];
export const KINDS = {
  approved: { label: 'Compra aprovada', text: 'Oi, {nome}! Pagamento de {produto} confirmado. Qualquer dúvida é só responder aqui.' },
  pix: { label: 'Pix ou boleto gerado', text: 'Oi, {nome}! Seu pedido de {produto} está aguardando pagamento. {pix}{link}' },
  abandoned: { label: 'Checkout abandonado', text: 'Oi, {nome}! Vi que você não concluiu a compra de {produto}. Posso ajudar? {link}' },
  refused: { label: 'Pagamento recusado', text: 'Oi, {nome}! O pagamento de {produto} não passou. Quer tentar de novo? {link}' },
  refund: { label: 'Reembolso ou chargeback', text: '' },
};
const RECOVERY = new Set(['pix', 'abandoned', 'refused']);

db.exec(`
  CREATE TABLE IF NOT EXISTS checkout_config (
    company_id TEXT PRIMARY KEY,
    secrets_json TEXT NOT NULL DEFAULT '{}',
    messages_json TEXT NOT NULL DEFAULT '{}',
    links_json TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE IF NOT EXISTS checkout_events (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    contact_id TEXT,
    product TEXT,
    amount_cents INTEGER,
    created_at TEXT NOT NULL,
    UNIQUE (company_id, provider, dedupe_key)
  );
`);

const parse = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };
function readConfig(companyId) {
  const row = db.prepare('SELECT * FROM checkout_config WHERE company_id = ?').get(companyId);
  const saved = parse(row?.messages_json, {});
  return {
    secrets: parse(row?.secrets_json, {}),
    messages: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, { enabled: false, text: v.text, ...saved[k] }])),
    links: parse(row?.links_json, []),
  };
}
export const paymentLinks = (companyId) => readConfig(companyId).links;

const failures = new Map(); // ip -> recusas no último minuto
function registerWebhookFailure(req) {
  const ip = req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  const recent = (failures.get(ip) || []).filter((ts) => now - ts < 60_000);
  recent.push(now);
  failures.set(ip, recent.slice(-21));
  if (failures.size > 5000) failures.clear();
  return recent.length > 20;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function isAuthentic(provider, req, secret, now = Date.now()) {
  if (!secret || !req.rawBody) return false;
  if (provider === 'hotmart') return safeEqual(req.headers['x-hotmart-hottok'], secret);
  if (provider === 'kiwify') {
    return safeEqual(req.query?.signature, crypto.createHmac('sha1', secret).update(req.rawBody).digest('hex'));
  }
  const signature = req.headers['x-cakto-signature'];
  const timestamp = req.headers['x-cakto-timestamp'];
  // Com cabeçalhos de assinatura não há volta para a validação só pelo corpo.
  if (signature !== undefined || timestamp !== undefined) {
    if (!signature || !/^\d+$/.test(String(timestamp)) || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
    const expected = 'v1=' + crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(req.rawBody).digest('hex');
    return String(signature).split(',').some((part) => safeEqual(part.trim(), expected));
  }
  return safeEqual(req.body?.secret, secret);
}

const CAKTO_KINDS = {
  purchase_approved: 'approved', pix_gerado: 'pix', boleto_gerado: 'pix', pix_expirado: 'abandoned',
  checkout_abandonment: 'abandoned', purchase_refused: 'refused', refund: 'refund', chargeback: 'refund',
};
const KIWIFY_KINDS = {
  order_approved: 'approved', pix_created: 'pix', billet_created: 'pix', order_rejected: 'refused',
  order_refunded: 'refund', chargeback: 'refund',
};
// Hotmart: o cabeçalho está na documentação oficial; nomes de eventos e campos precisam de um teste real.
const HOTMART_KINDS = {
  PURCHASE_APPROVED: 'approved', PURCHASE_COMPLETE: 'approved', PURCHASE_BILLET_PRINTED: 'pix',
  PURCHASE_OUT_OF_SHOPPING_CART: 'abandoned', PURCHASE_CANCELED: 'refused',
  PURCHASE_REFUNDED: 'refund', PURCHASE_CHARGEBACK: 'refund',
};
const cents = (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value) * 100) : null);

/** Converte o corpo do provedor em uma lista de vendas no mesmo formato. */
export function normalize(provider, body) {
  if (provider === 'cakto') {
    const kind = CAKTO_KINDS[body?.event];
    if (!kind) return [];
    // O webhook V2 manda data como lista.
    return [].concat(body.data || []).filter(Boolean).map((d) => ({
      kind,
      key: `${body.event}:${d.id || `${d.customerEmail}|${d.offer?.id}|${d.createdAt}`}`,
      name: d.customer?.name || d.customerName,
      phone: d.customer?.phone || d.customerCellphone,
      product: d.product?.name || d.offer?.name,
      amountCents: cents(d.amount ?? d.offer?.price),
      link: d.checkoutUrl || '',
      pix: d.pix?.qrCode || '',
    }));
  }
  if (provider === 'hotmart') {
    const kind = HOTMART_KINDS[body?.event];
    if (!kind) return [];
    const d = body.data || {};
    const buyer = d.buyer || {};
    const purchase = d.purchase || {};
    const payment = purchase.payment || {};
    const ddd = String(buyer.checkout_phone_code || '').replace(/\D/g, '');
    let phone = String(buyer.checkout_phone || buyer.phone || '').replace(/\D/g, '');
    if (ddd && phone && !phone.startsWith(ddd) && !phone.startsWith('55')) phone = ddd + phone;
    return [{
      kind,
      // APPROVED e COMPLETE chegam para a mesma compra: a chave é a transação.
      key: `${kind}:${purchase.transaction || body.id || `${buyer.email}|${d.product?.id}|${body.creation_date}`}`,
      name: buyer.name,
      phone,
      product: d.product?.name,
      amountCents: cents(purchase.price?.value),
      link: payment.billet_url || '',
      pix: payment.pix_code || '',
    }];
  }
  // Kiwify: os campos do comprador não estão documentados para o webhook; lê as grafias mais prováveis.
  const abandoned = !body?.webhook_event_type && /abandon/i.test(String(body?.status || ''));
  const kind = abandoned ? 'abandoned' : KIWIFY_KINDS[body?.webhook_event_type];
  if (!kind) return [];
  const c = body.Customer || body.customer || {};
  const p = body.Product || body.product || {};
  const phone = c.mobile || c.phone || body.phone || body.mobile;
  return [{
    kind,
    key: `${body.webhook_event_type || 'abandoned'}:${body.order_id || body.id || `${phone}|${body.created_at}`}`,
    name: c.full_name || c.name || c.first_name || body.name,
    phone,
    product: p.product_name || p.name || body.product_name,
    amountCents: null,
    link: body.checkout_link ? `https://pay.kiwify.com.br/${String(body.checkout_link).replace(/^.*\//, '')}` : '',
    pix: body.pix_code || '',
  }];
}

function phoneVariants(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 8) return [];
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  const list = [digits];
  // Celular brasileiro com e sem o nono dígito.
  if (digits.startsWith('55') && digits.length === 13) list.push(digits.slice(0, 4) + digits.slice(5));
  if (digits.startsWith('55') && digits.length === 12) list.push(`${digits.slice(0, 4)}9${digits.slice(4)}`);
  return list;
}

function findOrCreateContact(sale, now) {
  const variants = phoneVariants(sale.phone);
  if (!variants.length) return null;
  for (const phone of variants) {
    const found = db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);
    if (found) return found;
  }
  const id = uid('cnt');
  db.prepare(
    "INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, last_message_at, created_at) VALUES (?, ?, ?, 'novo', 'geral', 0, '{}', ?, ?)"
  ).run(id, String(sale.name || `Cliente ${variants[0].slice(-4)}`).slice(0, 120), variants[0], now, now);
  return db.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
}

function record(contactId, companyId, sender, agent, body, meta = {}) {
  db.prepare(
    'INSERT INTO messages (id, contact_id, sender, agent_name, body, meta_json, created_at, company_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(uid('msg'), contactId, sender, agent, body, JSON.stringify(meta), new Date().toISOString(), companyId);
}

const money = (value) => (value === null ? '' : (value / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));

/** Registra a venda uma única vez. Retorna a função de envio quando há mensagem automática. */
export function applySale(companyId, provider, sale, sendText) {
  const now = new Date().toISOString();
  const inserted = db.prepare(
    'INSERT OR IGNORE INTO checkout_events (id, company_id, provider, dedupe_key, kind, product, amount_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(uid('sale'), companyId, provider, sale.key, sale.kind, String(sale.product || ''), sale.amountCents, now);
  if (!inserted.changes) return null;

  const contact = findOrCreateContact(sale, now);
  const summary = [KINDS[sale.kind].label, sale.product, money(sale.amountCents)].filter(Boolean).join(' · ');
  if (!contact) return null; // sem telefone fica só na lista de vendas
  db.prepare('UPDATE checkout_events SET contact_id = ? WHERE company_id = ? AND provider = ? AND dedupe_key = ?').run(contact.id, companyId, provider, sale.key);
  db.prepare('UPDATE contacts SET last_message_at = ? WHERE id = ?').run(now, contact.id);
  record(contact.id, companyId, 'system', `Checkout ${provider}`, summary);
  if (sale.kind === 'approved') db.prepare("UPDATE contacts SET stage = 'fechado' WHERE id = ?").run(contact.id);

  const config = readConfig(companyId).messages[sale.kind];
  if (!config.enabled || !config.text.trim()) return null;
  // Não cobra quem já pagou: o Pix pode expirar ou chegar atrasado depois da aprovação.
  if (RECOVERY.has(sale.kind)) {
    const paid = db.prepare(
      "SELECT 1 FROM checkout_events WHERE company_id = ? AND contact_id = ? AND product = ? AND kind = 'approved' AND created_at >= ?"
    ).get(companyId, contact.id, String(sale.product || ''), new Date(Date.now() - 7 * 86400000).toISOString());
    if (paid) return null;
  }
  // Não atravessa um atendimento aberto de outra empresa no mesmo número.
  if (!claimRouting(contact.id, companyId)) {
    record(contact.id, companyId, 'system', 'Checkout', 'Mensagem automática não enviada: cliente em atendimento por outra empresa.');
    return null;
  }
  const values = {
    nome: String(contact.name || '').split(' ')[0],
    produto: sale.product || 'seu pedido',
    valor: money(sale.amountCents),
    link: sale.link,
    pix: sale.pix ? `Pix copia e cola: ${sale.pix} ` : '',
  };
  const text = config.text.replace(/\{(nome|produto|valor|link|pix)\}/g, (_, k) => values[k] || '').trim();
  return async () => {
    const wa = await sendText(contact.phone, text);
    record(contact.id, companyId, 'ai', 'Checkout', text, wa || {});
  };
}

export function registerCheckoutRoutes(app, { sendText }) {
  // Pública: autenticada pelo segredo da empresa.
  app.post('/api/checkout-hook/:provider/:company', (req, res) => {
    const { provider, company: companyId } = req.params;
    const company = PROVIDERS.includes(provider) ? getCompany(companyId) : null;
    const secret = company?.active ? decryptSecret(readConfig(companyId).secrets[provider]) : '';
    if (!isAuthentic(provider, req, secret)) {
      if (registerWebhookFailure(req)) return res.status(429).json({ error: 'Muitas tentativas recusadas.' });
      return res.status(401).json({ error: 'Assinatura ou segredo inválido.' });
    }
    try {
      const tasks = normalize(provider, req.body).map((sale) => applySale(companyId, provider, sale, sendText)).filter(Boolean);
      // Responde antes de enviar: a Cakto desiste em 8 segundos.
      res.json({ ok: true });
      for (const task of tasks) task().catch((err) => console.error('[checkout]', err?.message || err));
    } catch (err) {
      console.error('[checkout]', err?.message || err);
      res.status(500).json({ error: 'Falha ao registrar o evento.' });
    }
  });

  // Configuração: só o dono (o middleware bloqueia os demais).
  app.get('/api/checkout/:company', (req, res) => {
    if (!getCompany(req.params.company)) return res.status(404).json({ error: 'Empresa não encontrada.' });
    const config = readConfig(req.params.company);
    return res.json({
      configured: Object.fromEntries(PROVIDERS.map((p) => [p, Boolean(config.secrets[p])])),
      lastEvent: Object.fromEntries(PROVIDERS.map((p) => [
        p,
        db.prepare('SELECT created_at FROM checkout_events WHERE company_id = ? AND provider = ? ORDER BY created_at DESC LIMIT 1').get(req.params.company, p)?.created_at || null,
      ])),
      messages: config.messages,
      labels: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.label])),
      links: config.links,
      events: db.prepare(
        `SELECT e.id, e.provider, e.kind, e.product, e.amount_cents, e.created_at, c.name
         FROM checkout_events e LEFT JOIN contacts c ON c.id = e.contact_id
         WHERE e.company_id = ? ORDER BY e.created_at DESC LIMIT 30`
      ).all(req.params.company),
    });
  });

  app.put('/api/checkout/:company', (req, res) => {
    const id = req.params.company;
    if (!getCompany(id)) return res.status(404).json({ error: 'Empresa não encontrada.' });
    const config = readConfig(id);
    for (const p of PROVIDERS) {
      const value = String(req.body?.secrets?.[p] || '').trim();
      if (value) config.secrets[p] = encryptSecret(value.slice(0, 300)); // campo vazio mantém o atual
    }
    for (const kind of Object.keys(KINDS)) {
      const input = req.body?.messages?.[kind];
      if (input) config.messages[kind] = { enabled: Boolean(input.enabled), text: String(input.text || '').slice(0, 1000) };
    }
    if (Array.isArray(req.body?.links)) {
      config.links = req.body.links
        .map((l) => ({ name: String(l.name || '').trim().slice(0, 60), url: String(l.url || '').trim().slice(0, 500) }))
        .filter((l) => l.name && /^https:\/\//i.test(l.url))
        .slice(0, 30);
    }
    db.prepare(
      `INSERT INTO checkout_config (company_id, secrets_json, messages_json, links_json) VALUES (?, ?, ?, ?)
       ON CONFLICT(company_id) DO UPDATE SET secrets_json = excluded.secrets_json, messages_json = excluded.messages_json, links_json = excluded.links_json`
    ).run(id, JSON.stringify(config.secrets), JSON.stringify(config.messages), JSON.stringify(config.links));
    return res.json({ ok: true, links: config.links });
  });

  // Links de pagamento das empresas que o usuário atende.
  app.get('/api/company-inbox/links', (req, res) => {
    const user = req.authUser;
    if (!user) return res.status(401).json({ error: 'Entre com seu usuário.' });
    const mine = activeCompanies().filter(
      (c) => user.role === 'admin' || db.prepare('SELECT 1 FROM company_members WHERE user_id = ? AND company_id = ?').get(user.id, c.id)
    );
    return res.json({ links: Object.fromEntries(mine.map((c) => [c.id, paymentLinks(c.id)])) });
  });
}
