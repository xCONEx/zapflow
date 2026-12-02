/**
 * Consulta 2.1 — grounding, anti-fallback, períodos, agente×contato.
 * Valida intenção + ground truth SQL. Não maquia: ANSWERED ≠ CORRECT.
 */
import './fixtures-consult.mjs';
import { consultQuery } from '../server/consult.mjs';
import { db } from '../server/db.mjs';

const GT = {
  meetings: db.prepare('SELECT COUNT(*) c FROM meetings').get().c,
  clicks: db.prepare('SELECT COUNT(*) c FROM tracking_clicks').get().c,
  fernanda: db.prepare(`SELECT * FROM contacts WHERE name LIKE '%Fernanda%' LIMIT 1`).get(),
  liaMsgs: db.prepare(`SELECT COUNT(*) c FROM messages WHERE agent_name LIKE '%Lia%'`).get().c,
  proposals: db.prepare('SELECT COUNT(*) c FROM proposals').get().c,
};

function fold(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

const cases = [];

function add(id, q, check, ctxFactory = null) {
  cases.push({ id, q, check, ctxFactory });
}

add('agenda', 'quantas reuniões temos na agenda?', (out) => {
  const a = fold(out.answer);
  const bad = out.intent?.startsWith('auto_cat') || /carnaval|feriado|confraterniza/i.test(out.answer || '');
  const good =
    /agenda|meetings|compromisso/i.test(out.answer || '') &&
    (GT.meetings === 0 ? /nenhum|0|indispon|cadastrad/i.test(a) : true);
  return !bad && good && out.intent !== 'auto_cat_feriados';
});

add('utm-fernanda', 'mostra UTMs da Fernanda', (out) => {
  const a = fold(out.answer);
  const dumpOnly = /funil: 14 contatos/i.test(out.answer || '') && !/fernanda|origem|utm|atribu/i.test(a);
  return /fernanda|origem|utm|atribu|source|campaign/i.test(out.answer || '') && !dumpOnly;
});

add('tracking', 'tem tracking click pra algum lead?', (out) => {
  return (
    /tracking/i.test(out.answer || '') &&
    (GT.clicks === 0 ? /nenhum|0|indispon/i.test(fold(out.answer)) : true) &&
    !(/^Funil: 14/i.test(out.answer || '') && !/tracking/i.test(out.answer || ''))
  );
});

add('lia-mariana', 'o que a Lia já falou com a Mariana?', (out) => {
  const a = fold(out.answer);
  return (
    (/lia/i.test(out.answer || '') || /mensagem/i.test(a)) &&
    !(/^Funil: 14/i.test(out.answer || '') && !/mariana|lia/i.test(a))
  );
});

add('camp-agent-orders', 'cruza campanhas, mensagens da Lia e pedidos', (out) => {
  return (
    out.intent === 'reasoner' &&
    /campanha|pedido/i.test(out.answer || '') &&
    (out.toolsUsed || out.investigation?.toolsUsed || []).some((t) =>
      /campaign|agent|order/i.test(t)
    )
  );
});

add('period', 'compara a última semana com a anterior em leads', (out) => {
  const a = fold(out.answer);
  return /periodo|período|ultimos|últimos|vs|anterior|Δ|delta/i.test(a) && !/^Funil: 14 contatos/i.test(out.answer || '');
});

add('follow-origin', 'e a origem dela?', async () => {}, null);
// handled below with context

add('insufficient', 'e o deal value?', (out) => {
  // sem contexto: deve pedir esclarecimento OU não pedir CNPJ como se fosse empresa
  return !/manda (o )?cnpj|gancho: site, cnpj/i.test(out.answer || '');
});

add('topic-change', 'CNPJ 19131243000197', (out) => {
  return out.ok !== false && (out.intent?.includes('cnpj') || /cnpj|razao|razão|empresa/i.test(out.answer || ''));
});

let pass = 0;
const rows = [];

console.log('GT', GT);

for (const c of cases) {
  if (c.id === 'follow-origin') continue;
  const out = await consultQuery(c.q);
  const ok = await c.check(out);
  rows.push({ id: c.id, ok, intent: out.intent, rounds: out.investigation?.rounds, tools: out.toolsUsed || out.investigation?.toolsUsed });
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${c.id} | ${out.intent} | r=${out.investigation?.rounds || 0} | ${c.q}`);
  if (!ok) console.log('  ', String(out.answer || '').slice(0, 180).replace(/\n/g, ' | '));
  if (ok) pass += 1;
}

// Follow-up chain
{
  const first = await consultQuery('como ta a Fernanda Alves?');
  const ctx = {
    entities: first.entities,
    matches: first.matches,
    data: {
      ...(first.data || {}),
      investigationFocus: first.investigationFocus || first.data?.investigationFocus || {
        contactId: first.entities?.contactId || GT.fernanda?.id,
        focusName: first.entities?.name || GT.fernanda?.name,
        contactIds: [first.entities?.contactId || GT.fernanda?.id].filter(Boolean),
      },
    },
    investigationFocus: first.investigationFocus || {
      contactId: first.entities?.contactId || GT.fernanda?.id,
      focusName: first.entities?.name || GT.fernanda?.name,
      contactIds: [first.entities?.contactId || GT.fernanda?.id].filter(Boolean),
    },
  };
  // consultQuery(question, context) — segundo arg é o contexto direto
  const origin = await consultQuery('e a origem dela?', ctx);
  const deal = await consultQuery('e o deal value?', ctx);
  const originOk =
    /fernanda/i.test(origin.answer || '') &&
    /origem|atribu|source|campaign|nao atribu|não atribu/i.test(origin.answer || '') &&
    !/^Origem: 14 lead/i.test(origin.answer || '') &&
    !/^Funil: 14/i.test(origin.answer || '');
  const dealOk =
    /3150/i.test(deal.answer || '') &&
    /fernanda/i.test(deal.answer || '') &&
    !/manda (o )?cnpj/i.test(deal.answer || '') &&
    !/^Funil: 14/i.test(deal.answer || '');
  console.log(`${originOk ? 'PASS' : 'FAIL'} | follow-origin | ${origin.intent} | r=${origin.investigation?.rounds || 0}`);
  if (!originOk) console.log('  ', String(origin.answer || '').slice(0, 200).replace(/\n/g, ' | '));
  console.log(`${dealOk ? 'PASS' : 'FAIL'} | follow-deal | ${deal.intent} | r=${deal.investigation?.rounds || 0}`);
  if (!dealOk) console.log('  ', String(deal.answer || '').slice(0, 200).replace(/\n/g, ' | '));
  if (originOk) pass += 1;
  if (dealOk) pass += 1;
  rows.push({ id: 'follow-origin', ok: originOk, intent: origin.intent, rounds: origin.investigation?.rounds });
  rows.push({ id: 'follow-deal', ok: dealOk, intent: deal.intent, rounds: deal.investigation?.rounds });
}

// Multi-round: campanhas + agente
{
  const out = await consultQuery(
    'Quais campanhas geraram mais pedidos e qual agente converteu melhor esses leads?'
  );
  const rounds = out.investigation?.rounds || 0;
  const tools = out.toolsUsed || out.investigation?.toolsUsed || [];
  const ok =
    rounds >= 2 ||
    tools.includes('campaign_agent_orders') ||
    (tools.includes('campaign_stats') && tools.some((t) => /agent/i.test(t)));
  console.log(`${ok ? 'PASS' : 'FAIL'} | multi-round-slots | rounds=${rounds} tools=${tools.join(',')}`);
  if (ok) pass += 1;
  rows.push({ id: 'multi-round-slots', ok, rounds, tools });
}

// Agent vs contact ambiguity (Lia is agent)
{
  const out = await consultQuery('desempenho da Lia');
  const ok =
    /agente|lia|desempenho|contato/i.test(out.answer || '') &&
    (out.toolsUsed || out.investigation?.toolsUsed || []).some((t) =>
      /agent|resolve/i.test(t)
    );
  console.log(`${ok ? 'PASS' : 'FAIL'} | agent-not-contact | ${out.intent}`);
  if (!ok) console.log('  ', String(out.answer || '').slice(0, 180).replace(/\n/g, ' | '));
  if (ok) pass += 1;
  rows.push({ id: 'agent-not-contact', ok, intent: out.intent });
}

const total = rows.length;
console.log(`\n${pass}/${total} correct (not merely answered)`);
process.exit(pass === total ? 0 : 1);
