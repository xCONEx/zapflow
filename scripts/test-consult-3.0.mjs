/**
 * Consulta 3.0 — Operational Intelligence.
 * Ground truth SQL + anti-invent; ações sensíveis só com pending/confirm.
 */
import './fixtures-consult.mjs';
import { consultQuery } from '../server/consult.mjs';
import { applyConsultAction } from '../server/consult-intel.mjs';
import { interpret } from '../server/intel/reasoner.mjs';
import {
  purchaseIntentScan,
  recoveryOpportunities,
  investigateOperation,
  buildContactJourney,
} from '../server/intel/ops-intel.mjs';
import { db } from '../server/db.mjs';

const GT = {
  contacts: db.prepare('SELECT COUNT(*) c FROM contacts').get().c,
  fernanda: db.prepare(`SELECT * FROM contacts WHERE name LIKE '%Fernanda%' LIMIT 1`).get(),
  agents: db.prepare('SELECT name FROM agents LIMIT 5').all().map((a) => a.name),
  proposals: db.prepare('SELECT COUNT(*) c FROM proposals').get().c,
  stale: db
    .prepare(
      `SELECT COUNT(*) c FROM contacts
       WHERE stage NOT IN ('fechado','perdido')
         AND (last_message_at IS NULL OR last_message_at < datetime('now','-5 days'))`
    )
    .get().c,
};

function fold(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

function toolsOf(out) {
  return out.toolsUsed || out.investigation?.toolsUsed || [];
}

let pass = 0;
const rows = [];

function check(id, ok, detail = '') {
  rows.push({ id, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${id}${detail ? ` | ${detail}` : ''}`);
  if (ok) pass += 1;
}

console.log('GT', {
  contacts: GT.contacts,
  fernanda: GT.fernanda?.name,
  agents: GT.agents,
  proposals: GT.proposals,
  staleApprox: GT.stale,
});

// Unit: ops modules
{
  const intent = purchaseIntentScan({ limit: 40 });
  check(
    'unit-intent',
    typeof intent.count === 'number' && Array.isArray(intent.items),
    `count=${intent.count}`
  );
}
{
  const rec = recoveryOpportunities({ days: 5, limit: 10 });
  check(
    'unit-recovery',
    typeof rec.count === 'number' && Array.isArray(rec.recommendations),
    `count=${rec.count}`
  );
  const withPending = rec.recommendations.filter((r) => r.pendingAction?.needsConfirmation);
  check(
    'unit-recovery-pending',
    rec.count === 0 || withPending.length > 0,
    `pending=${withPending.length}`
  );
}
{
  const inv = investigateOperation({ question: 'onde estou perdendo vendas' });
  check(
    'unit-investigate',
    inv.ok && inv.diagnosis?.snapshot && Array.isArray(inv.recommendations),
    `recs=${inv.recommendations?.length}`
  );
}
{
  if (GT.fernanda?.id) {
    const j = buildContactJourney(GT.fernanda.id);
    check(
      'unit-journey',
      j.ok && Array.isArray(j.events) && j.events.length > 0,
      `events=${j.events?.length}`
    );
  } else {
    check('unit-journey', false, 'Fernanda ausente');
  }
}

// Interpret goals
{
  const i = interpret('Investigue minha operação comercial');
  check(
    'goal-ops',
    i.goals.includes('ops_autonomous') && i.requiredSlots.includes('investigate_operation'),
    i.goals.join(',')
  );
}
{
  const i = interpret('Quais oportunidades posso recuperar hoje?');
  check(
    'goal-recovery',
    i.goals.includes('recovery') || i.goals.includes('ops_autonomous'),
    i.goals.join(',')
  );
}
{
  const i = interpret(`jornada completa da ${GT.fernanda?.name || 'Fernanda'}`);
  check('goal-journey', i.goals.includes('journey'), i.goals.join(','));
}
{
  const i = interpret('sinais de intenção de compra nas conversas');
  check('goal-intent', i.goals.includes('purchase_intent'), i.goals.join(','));
}

// End-to-end consult
{
  const out = await consultQuery('Investigue minha operação comercial');
  const tools = toolsOf(out);
  const a = fold(out.answer);
  const ok =
    out.ok !== false &&
    out.intent === 'reasoner' &&
    tools.some((t) => /investigate_operation|recovery_opportunities/.test(t)) &&
    /diagn[oó]stico|recomenda|opera|funil|contato/i.test(a) &&
    !/manda (o )?cnpj/i.test(out.answer || '');
  check(
    'e2e-ops',
    ok,
    `intent=${out.intent} tools=${tools.slice(0, 5).join(',')} recs=${(out.recommendations || []).length}`
  );
}
{
  const out = await consultQuery('Quais oportunidades posso recuperar hoje?');
  const tools = toolsOf(out);
  const ok =
    out.ok !== false &&
    tools.some((t) => /recovery_opportunities|investigate_operation|stale_leads/.test(t)) &&
    !/^Funil: \d+ contatos/i.test(out.answer || '');
  check('e2e-recovery', ok, `tools=${tools.slice(0, 4).join(',')}`);
}
{
  const out = await consultQuery(`mostra a jornada da ${GT.fernanda?.name || 'Fernanda Alves'}`);
  const tools = toolsOf(out);
  const a = fold(out.answer);
  const ok =
    out.ok !== false &&
    (/jornada|fernanda|evento|stage|aquisi/i.test(a) || tools.includes('contact_journey')) &&
    !(/^Funil: \d+/i.test(out.answer || '') && !/jornada|fernanda/i.test(a));
  check('e2e-journey', ok, `tools=${tools.slice(0, 4).join(',')}`);
}
{
  const out = await consultQuery('quem mostrou intenção de compra nas mensagens?');
  const tools = toolsOf(out);
  const ok =
    out.ok !== false &&
    (tools.includes('purchase_intent_scan') || /inten[cç][aã]o|compra|sinal/i.test(out.answer || ''));
  check('e2e-intent', ok, `tools=${tools.slice(0, 4).join(',')}`);
}

// Prescriptive confirm — prepare only, no WA send
{
  const prep = applyConsultAction({
    action: 'propose_followup',
    payload: { contactId: GT.fernanda?.id, name: GT.fernanda?.name || 'Teste' },
  });
  check(
    'action-followup',
    prep.ok && prep.prepared && /follow-up preparado/i.test(prep.message || ''),
    prep.message
  );
}

const total = rows.length;
console.log(`\n${pass}/${total} ok`);
process.exit(pass === total ? 0 : 1);
