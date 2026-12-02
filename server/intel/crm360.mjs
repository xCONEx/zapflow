/**
 * CRM 360 — consultas cruzadas reais (SQLite). Sem inventar registro.
 */
import { db } from '../db.mjs';
import { listStaleLeads, topBuyers, topCampaigns, buildOpsSnapshot } from './context.mjs';
import { extractObjectionCandidates } from './learning-auto.mjs';
import { listLearnings, recallLearnings } from './memory.mjs';
import { pctChange } from './periods.mjs';

function fold(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function daysAgoIso(days) {
  return new Date(Date.now() - days * 86400000).toISOString();
}

function hasOrder(contactId) {
  const row = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE contact_id = ?').get(contactId);
  return (row?.c || 0) > 0;
}

/** Leads por origem (instagram/utm) × estágio × agente × sem compra. */
export function investigateOriginFunnel({
  source = '',
  campaign = '',
  agent = '',
  withoutPurchase = false,
  stages = null,
  limit = 40,
} = {}) {
  const src = fold(source);
  const camp = fold(campaign);
  const ag = fold(agent);
  let rows = db
    .prepare(
      `SELECT id, name, phone, stage, deal_value, last_message_at, created_at,
              origin_source, origin_medium, origin_campaign, notes
       FROM contacts
       ORDER BY COALESCE(last_message_at, created_at) DESC
       LIMIT 500`
    )
    .all();

  rows = rows.filter((c) => {
    const os = fold(c.origin_source);
    const om = fold(c.origin_medium);
    const oc = fold(c.origin_campaign);
    const blob = `${os} ${om} ${oc}`;
    if (src) {
      const hit =
        os.includes(src) ||
        om.includes(src) ||
        oc.includes(src) ||
        blob.includes(src) ||
        (src === 'instagram' && (blob.includes('ig') || blob.includes('insta') || blob.includes('meta')));
      if (!hit) return false;
    }
    if (camp && !oc.includes(camp) && !blob.includes(camp)) return false;
    if (Array.isArray(stages) && stages.length && !stages.includes(c.stage)) return false;
    if (withoutPurchase) {
      if (c.stage === 'fechado') return false;
      if (hasOrder(c.id)) return false;
    }
    return true;
  });

  if (ag) {
    rows = rows.filter((c) => {
      const msgs = db
        .prepare(
          `SELECT agent_name FROM messages WHERE contact_id = ? AND agent_name IS NOT NULL AND agent_name != '' LIMIT 20`
        )
        .all(c.id);
      return msgs.some((m) => fold(m.agent_name).includes(ag));
    });
  }

  const sliced = rows.slice(0, limit).map((c) => {
    const agents = db
      .prepare(
        `SELECT DISTINCT agent_name AS name FROM messages
         WHERE contact_id = ? AND agent_name IS NOT NULL AND agent_name != ''`
      )
      .all(c.id)
      .map((r) => r.name);
    const proposals = db
      .prepare(
        `SELECT id, title, status, amount, created_at FROM proposals WHERE contact_id = ? ORDER BY created_at DESC LIMIT 5`
      )
      .all(c.id);
    return {
      id: c.id,
      name: c.name,
      stage: c.stage,
      dealValue: Number(c.deal_value) || 0,
      lastMessageAt: c.last_message_at,
      origin: {
        source: c.origin_source || '',
        medium: c.origin_medium || '',
        campaign: c.origin_campaign || '',
      },
      agents,
      proposals,
      orderCount: db.prepare('SELECT COUNT(*) AS c FROM orders WHERE contact_id = ?').get(c.id)?.c || 0,
    };
  });

  return {
    filters: { source: src || null, campaign: camp || null, agent: ag || null, withoutPurchase, stages },
    count: sliced.length,
    scanned: rows.length,
    leads: sliced,
  };
}

/** Propostas enviadas sem resposta do cliente depois. */
export function proposalsWithoutReply({ days = 3, limit = 25 } = {}) {
  const cutoff = daysAgoIso(days);
  const props = db
    .prepare(
      `SELECT p.id, p.contact_id, p.title, p.amount, p.status, p.created_at, c.name, c.stage, c.last_message_at
       FROM proposals p
       JOIN contacts c ON c.id = p.contact_id
       WHERE c.stage NOT IN ('fechado')
       ORDER BY p.created_at DESC
       LIMIT 80`
    )
    .all();

  const out = [];
  for (const p of props) {
    const after = db
      .prepare(
        `SELECT id, body, created_at FROM messages
         WHERE contact_id = ? AND sender = 'client' AND created_at > ?
         ORDER BY created_at ASC LIMIT 1`
      )
      .get(p.contact_id, p.created_at);
    if (after) continue;
    if (p.created_at && p.created_at > cutoff && days > 0) {
      /* still recent — include if no client reply after proposal */
    }
    out.push({
      proposalId: p.id,
      contactId: p.contact_id,
      name: p.name,
      stage: p.stage,
      title: p.title,
      amount: p.amount,
      status: p.status,
      proposedAt: p.created_at,
      lastMessageAt: p.last_message_at,
      daysSince: p.created_at
        ? Math.floor((Date.now() - new Date(p.created_at).getTime()) / 86400000)
        : null,
    });
    if (out.length >= limit) break;
  }
  return { days, count: out.length, items: out };
}

export function objectionStats({ limitMsgs = 120 } = {}) {
  const { buckets } = extractObjectionCandidates({ limit: limitMsgs });
  const ranked = Object.entries(buckets)
    .map(([key, items]) => ({
      key,
      label:
        key === 'preco'
          ? 'preço/valor'
          : key === 'depois'
            ? 'depois/pensar'
            : key === 'concorrente'
              ? 'concorrente'
              : 'dúvida',
      count: items.length,
      samples: items.slice(0, 5),
    }))
    .sort((a, b) => b.count - a.count);
  return {
    totalTagged: ranked.reduce((s, r) => s + r.count, 0),
    ranked,
  };
}

/** Tempo de 1ª resposta do agente × estágio fechado (amostra real). */
export function responseTimeVsConversion({ sample = 80 } = {}) {
  const contacts = db
    .prepare(
      `SELECT id, name, stage, created_at FROM contacts
       ORDER BY created_at DESC LIMIT ?`
    )
    .all(sample);

  const rows = [];
  for (const c of contacts) {
    const firstClient = db
      .prepare(
        `SELECT created_at FROM messages WHERE contact_id = ? AND sender = 'client'
         ORDER BY created_at ASC LIMIT 1`
      )
      .get(c.id);
    const firstAgent = db
      .prepare(
        `SELECT created_at FROM messages
         WHERE contact_id = ? AND sender IN ('agent','bot','business','me')
         ORDER BY created_at ASC LIMIT 1`
      )
      .get(c.id);
    if (!firstClient?.created_at || !firstAgent?.created_at) continue;
    const ms =
      new Date(firstAgent.created_at).getTime() - new Date(firstClient.created_at).getTime();
    if (ms < 0 || ms > 14 * 86400000) continue;
    rows.push({
      id: c.id,
      name: c.name,
      stage: c.stage,
      responseMinutes: Math.round(ms / 60000),
      won: c.stage === 'fechado',
    });
  }

  const won = rows.filter((r) => r.won);
  const open = rows.filter((r) => !r.won);
  const avg = (arr) =>
    arr.length ? Math.round(arr.reduce((s, r) => s + r.responseMinutes, 0) / arr.length) : null;

  return {
    sampleSize: rows.length,
    avgResponseMinutesWon: avg(won),
    avgResponseMinutesOpen: avg(open),
    wonCount: won.length,
    openCount: open.length,
    note:
      rows.length < 5
        ? 'Amostra pequena — relação ainda frágil; não trate como causalidade.'
        : 'Médias observadas na base; correlação, não prova de causa.',
    rows: rows.slice(0, 20),
  };
}

export function openOpportunities({ limit = 20 } = {}) {
  const hot = db
    .prepare(
      `SELECT id, name, stage, deal_value, last_message_at, origin_campaign, origin_source
       FROM contacts
       WHERE stage IN ('proposta','reuniao','qualificacao') AND deal_value > 0
       ORDER BY deal_value DESC LIMIT ?`
    )
    .all(limit);
  const stale = listStaleLeads(5, 15);
  const props = proposalsWithoutReply({ days: 2, limit: 10 });
  return {
    valuedOpen: hot,
    stale5d: stale,
    proposalsNoReply: props.items,
  };
}

/** Diagnóstico 360 consolidado a partir de dados reais. */
export function operationDiagnosis() {
  const snap = buildOpsSnapshot();
  const camps = topCampaigns(8);
  const buyers = topBuyers(8);
  const objs = objectionStats();
  const stale = listStaleLeads(5, 12);
  const props = proposalsWithoutReply({ days: 3, limit: 12 });
  const resp = responseTimeVsConversion({ sample: 60 });
  const learnings = listLearnings({ limit: 8 });
  const conversionRate =
    snap.totalContacts > 0
      ? Math.round(((snap.byStage?.fechado || 0) / snap.totalContacts) * 1000) / 10
      : null;

  const missing = [];
  if (!snap.msgCount) missing.push('mensagens no Inbox');
  if (!snap.orderCount) missing.push('pedidos');
  if (!camps.some((c) => c.campaign !== '(sem campanha)')) missing.push('UTM/origem atribuída');
  if (!objs.totalTagged) missing.push('objeções em mensagens');

  return {
    snapshot: snap,
    conversionRatePct: conversionRate,
    campaigns: camps,
    buyers,
    objections: objs,
    stale,
    proposalsNoReply: props,
    response: resp,
    learnings,
    missing,
  };
}

export function learningsAboutConversations(question, limit = 8) {
  const recalled = recallLearnings(question || 'conversa objeção aprendizado', limit);
  const objs = objectionStats();
  return { learnings: recalled, objections: objs };
}

/** Agenda CRM (tabela meetings) — não feriados/clima. */
export function listMeetings({ contactId = null, contactName = '', limit = 30 } = {}) {
  let rows;
  if (contactId) {
    rows = db
      .prepare(
        `SELECT m.*, c.name AS contact_name FROM meetings m
         LEFT JOIN contacts c ON c.id = m.contact_id
         WHERE m.contact_id = ?
         ORDER BY m.scheduled_at ASC LIMIT ?`
      )
      .all(contactId, limit);
  } else if (contactName && String(contactName).trim().length >= 2) {
    const like = `%${contactName}%`;
    rows = db
      .prepare(
        `SELECT m.*, c.name AS contact_name FROM meetings m
         LEFT JOIN contacts c ON c.id = m.contact_id
         WHERE c.name LIKE ? COLLATE NOCASE
         ORDER BY m.scheduled_at ASC LIMIT ?`
      )
      .all(like, limit);
  } else {
    rows = db
      .prepare(
        `SELECT m.*, c.name AS contact_name FROM meetings m
         LEFT JOIN contacts c ON c.id = m.contact_id
         ORDER BY m.scheduled_at ASC LIMIT ?`
      )
      .all(limit);
  }
  return {
    count: rows.length,
    meetings: rows.map((m) => ({
      id: m.id,
      contactId: m.contact_id,
      contactName: m.contact_name || '',
      title: m.title,
      scheduledAt: m.scheduled_at,
      status: m.status,
      notes: m.notes || '',
      meetUrl: m.meet_url || '',
    })),
    unavailable: rows.length === 0 ? 'Nenhum compromisso na tabela meetings.' : null,
  };
}

export function trackingStats({ contactId = null, limit = 30 } = {}) {
  let rows;
  if (contactId) {
    rows = db
      .prepare(
        `SELECT * FROM tracking_clicks WHERE contact_id = ? ORDER BY created_at DESC LIMIT ?`
      )
      .all(contactId, limit);
  } else {
    rows = db
      .prepare(`SELECT * FROM tracking_clicks ORDER BY created_at DESC LIMIT ?`)
      .all(limit);
  }
  const bySource = {};
  for (const r of rows) {
    const k = r.source || r.campaign || '(sem source)';
    bySource[k] = (bySource[k] || 0) + 1;
  }
  return {
    count: rows.length,
    bySource,
    clicks: rows.slice(0, limit).map((r) => ({
      id: r.id,
      contactId: r.contact_id,
      source: r.source,
      medium: r.medium,
      campaign: r.campaign,
      ref: r.ref,
      at: r.created_at,
    })),
    unavailable: rows.length === 0 ? 'Nenhum tracking_clicks na base.' : null,
  };
}

/** Resolve se o nome é agente (messages.agent_name / agents) ou contato. */
export function resolveEntityName(name) {
  const q = String(name || '').trim();
  if (q.length < 2) return { kind: 'unknown', name: q };
  const like = `%${q}%`;
  const agentsTable = db
    .prepare(`SELECT id, name, role FROM agents WHERE name LIKE ? COLLATE NOCASE LIMIT 5`)
    .all(like);
  const agentMsgs = db
    .prepare(
      `SELECT agent_name AS name, COUNT(*) AS c FROM messages
       WHERE agent_name IS NOT NULL AND agent_name != '' AND agent_name LIKE ? COLLATE NOCASE
       GROUP BY agent_name ORDER BY c DESC LIMIT 5`
    )
    .all(like);
  const contacts = db
    .prepare(
      `SELECT id, name, stage, phone FROM contacts WHERE name LIKE ? COLLATE NOCASE LIMIT 5`
    )
    .all(like);

  const agents = [
    ...agentsTable.map((a) => ({ id: a.id, name: a.name, role: a.role, via: 'agents' })),
    ...agentMsgs
      .filter((a) => !agentsTable.some((t) => fold(t.name).includes(fold(a.name))))
      .map((a) => ({ id: null, name: a.name, role: 'inbox', via: 'messages', msgCount: a.c })),
  ];

  if (agents.length && !contacts.length) {
    return { kind: 'agent', name: q, agents, contacts: [] };
  }
  if (contacts.length && !agents.length) {
    return { kind: 'contact', name: q, agents: [], contacts };
  }
  if (agents.length && contacts.length) {
    return {
      kind: 'ambiguous',
      name: q,
      agents,
      contacts,
      note: 'Nome existe como agente e como contato — use o contexto da pergunta.',
    };
  }
  return { kind: 'unknown', name: q, agents: [], contacts: [] };
}

export function messagesByAgentAndContact({ agent = '', contactName = '', contactId = '', limit = 20 } = {}) {
  const ag = String(agent || '').trim();
  let cid = contactId;
  if (!cid && contactName) {
    const hits = db
      .prepare(`SELECT id FROM contacts WHERE name LIKE ? COLLATE NOCASE LIMIT 1`)
      .all(`%${contactName}%`);
    cid = hits[0]?.id;
  }
  if (!ag && !cid) return { count: 0, messages: [], missing: ['agent ou contact'] };

  let sql = `SELECT m.id, m.contact_id, m.sender, m.agent_name, m.body, m.created_at, c.name AS contact_name
             FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE 1=1`;
  const params = [];
  if (ag) {
    sql += ` AND m.agent_name LIKE ? COLLATE NOCASE`;
    params.push(`%${ag}%`);
  }
  if (cid) {
    sql += ` AND m.contact_id = ?`;
    params.push(cid);
  }
  sql += ` ORDER BY m.created_at DESC LIMIT ?`;
  params.push(limit);
  const rows = db.prepare(sql).all(...params);
  return {
    count: rows.length,
    agent: ag || null,
    contactId: cid || null,
    messages: rows.map((r) => ({
      id: r.id,
      contactId: r.contact_id,
      contactName: r.contact_name,
      sender: r.sender,
      agent: r.agent_name,
      body: String(r.body || '').slice(0, 220),
      at: r.created_at,
    })),
    unavailable: rows.length === 0 ? 'Nenhuma mensagem com esse filtro agente×contato.' : null,
  };
}

export function agentPerformance({ agent = '', limit = 20 } = {}) {
  const ag = String(agent || '').trim();
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.stage, c.deal_value, c.origin_campaign,
              COUNT(m.id) AS msgs
       FROM messages m
       JOIN contacts c ON c.id = m.contact_id
       WHERE m.agent_name LIKE ? COLLATE NOCASE
       GROUP BY c.id
       ORDER BY msgs DESC
       LIMIT ?`
    )
    .all(`%${ag || '%'}%`, limit);

  const orderSum = db
    .prepare(
      `SELECT COALESCE(SUM(o.total_amount),0) AS s
       FROM orders o
       WHERE o.contact_id IN (
         SELECT DISTINCT contact_id FROM messages WHERE agent_name LIKE ? COLLATE NOCASE
       )`
    )
    .get(`%${ag || '%'}%`);

  return {
    agent: ag || '(todos)',
    contactsTouched: rows.length,
    orderRevenue: orderSum?.s || 0,
    contacts: rows.map((r) => ({
      id: r.id,
      name: r.name,
      stage: r.stage,
      dealValue: r.deal_value,
      msgs: r.msgs,
      campaign: r.origin_campaign,
    })),
  };
}

/** Compara métricas CRM em dois intervalos ISO. */
export function comparePeriods({ current, previous } = {}) {
  const countIn = (from, to) =>
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM contacts
         WHERE julianday(created_at)>=julianday(?) AND julianday(created_at)<julianday(?)`
      )
      .get(from, to)?.c || 0;
  const ordersIn = (from, to) =>
    db
      .prepare(
        `SELECT COUNT(*) AS c, COALESCE(SUM(total_amount),0) AS s FROM orders
         WHERE julianday(created_at)>=julianday(?) AND julianday(created_at)<julianday(?)`
      )
      .get(from, to) || { c: 0, s: 0 };
  const msgsIn = (from, to) =>
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM messages
         WHERE julianday(created_at)>=julianday(?) AND julianday(created_at)<julianday(?)`
      )
      .get(from, to)?.c || 0;

  const cur = {
    contacts: countIn(current.from, current.to),
    orders: ordersIn(current.from, current.to).c,
    orderRevenue: ordersIn(current.from, current.to).s,
    messages: msgsIn(current.from, current.to),
  };
  const prev = {
    contacts: countIn(previous.from, previous.to),
    orders: ordersIn(previous.from, previous.to).c,
    orderRevenue: ordersIn(previous.from, previous.to).s,
    messages: msgsIn(previous.from, previous.to),
  };

  const delta = {
    contacts: pctChange(cur.contacts, prev.contacts),
    orders: pctChange(cur.orders, prev.orders),
    orderRevenue: pctChange(cur.orderRevenue, prev.orderRevenue),
    messages: pctChange(cur.messages, prev.messages),
  };

  return {
    current: { ...current, metrics: cur },
    previous: { ...previous, metrics: prev },
    delta,
  };
}

export function campaignAgentOrdersCross({ agent = '', limit = 20 } = {}) {
  const token = agent.trim().toLowerCase();
  const attributed = `SELECT m.agent_name FROM messages m WHERE m.contact_id=o.contact_id AND m.sender='ai'
    AND julianday(m.created_at)<=julianday(o.created_at) AND m.agent_name IS NOT NULL`;
  const orders=db.prepare(`SELECT o.*,c.name,c.origin_campaign,
    (SELECT group_concat(DISTINCT agent_name) FROM (${attributed})) AS agents
    FROM orders o LEFT JOIN contacts c ON c.id=o.contact_id
    WHERE ?='' OR EXISTS (${attributed} AND
      (lower(m.agent_name)=? OR lower(trim(substr(m.agent_name,1,instr(m.agent_name,' · ')-1)))=?))
    ORDER BY julianday(o.created_at) DESC LIMIT ?`).all(token,token,token,limit);
  return {agent:agent?{agent}:null,orders:orders.map(o=>({id:o.id,contactId:o.contact_id,contactName:o.name||'(sem vínculo)',item:o.item_name,amount:o.total_amount,stage:o.op_stage,campaign:o.origin_campaign||'',agents:o.agents||''})),
    note:orders.length?'Atendimentos registrados até a criação de cada pedido. Atribuição de venda e pagamento não verificados.':'Nenhum pedido com os vínculos solicitados.'};
}
