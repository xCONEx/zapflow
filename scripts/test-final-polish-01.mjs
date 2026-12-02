// ============================================================================
// Suíte de Validação Operacional em Base Isolada (:memory:)
// Final Polish 01 — Integridade de Indicadores, Kanban Transacional e
// Agenda Google Calendar / Google Meet.
// ============================================================================

process.env.NODE_ENV = 'test';
process.env.ZAPFLOW_TEST_MEMORY = '1';

import assert from 'node:assert/strict';

// Máquina num fuso diferente do da agenda (America/Sao_Paulo): pega horário calculado no fuso errado.
process.env.TZ = 'Asia/Tokyo';

const { db, DB_PATH, uid } = await import('../server/db.mjs');
if (DB_PATH !== ':memory:') {
  throw new Error(`Abortado: teste isolado exige DB_PATH === ':memory:', recebido: ${DB_PATH}`);
}
const { initFinanceV3Schema, computeFinancialOverview, registerEntryPayment, syncOrderToFinance } = await import('../server/finance-v3.mjs');
const { initTrackingV3Schema } = await import('../server/tracking-v3.mjs');
const { computeUnifiedMetrics } = await import('../server/metrics-unified.mjs');
const { initKanbanSchema, moveKanbanCard, listKanbanHistory, updateBoardStages } = await import('../server/kanban.mjs');
const {
  initAgendaSchema,
  setGoogleCalendarTransportForTests,
  updateGoogleCalendarConfig,
  buildGoogleOAuthUrl,
  completeGoogleOAuthCallback,
  listGoogleCalendars,
  selectGoogleCalendar,
  testGoogleCalendarConnection,
  disconnectGoogleCalendar,
  getAvailability,
  createMeeting,
  updateMeeting,
  cancelMeeting,
  syncFromGoogleCalendar,
  listMeetingHistory,
} = await import('../server/google-calendar.mjs');

initFinanceV3Schema();
initTrackingV3Schema();
initKanbanSchema();
initAgendaSchema();

// Limpa registros demo para validar cenários limpos e controlados
db.exec('DELETE FROM fin_entry_payments; DELETE FROM fin_entries; DELETE FROM orders; DELETE FROM expenses; DELETE FROM proposals; DELETE FROM meetings; DELETE FROM meeting_history; DELETE FROM kanban_history; DELETE FROM messages; DELETE FROM contacts;');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('\n[FINAL POLISH 01] Executando testes em base isolada (:memory:)...\n');

// ----------------------------------------------------------------------------
// 1. INTEGRIDADE DE INDICADORES UNIFICADOS
// ----------------------------------------------------------------------------
await test('1.1 Base vazia não inventa margem 100%, winRate 8% nem séries estáticas', () => {
  const m = computeUnifiedMetrics({ days: 30, whatsappStatus: { status: 'disconnected' }, voiceStatus: { builtinReady: true }, publicApisCount: 116 });
  assert.equal(m.finance.operatingMarginPct, null, 'Margem sem base deve ser null');
  assert.equal(m.proposals.winRatePct, null, 'Taxa de aceite sem propostas decididas deve ser null');
  assert.equal(m.commercial.conversionRatePct, null, 'Conversão sem contatos deve ser null');
  assert.equal(m.orders.completionRatePct, null, 'Conclusão sem pedidos deve ser null');
  assert.equal(m.finance.activitySeries7d.length, 7);
  assert.ok(m.finance.activitySeries7d.every((d) => d.receivedBrl === 0 && d.billedBrl === 0), 'Série 7d vazia deve ser zero');
  assert.equal(m.sidebar.inboxAwaiting, 0);
  assert.equal(m.sidebar.kanbanActive, 0);
  assert.equal(m.sidebar.meetingsUpcoming, 0);
});

const now = new Date().toISOString();
const c1 = 'cnt_t1';
const c2 = 'cnt_t2';
const c3 = 'cnt_t3';
db.prepare("INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, sort_order, last_message_at, created_at) VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)").run(
  c1, 'Ana Silva', '5511911110001', 'novo', 'agencia', 2000, 0, now, now
);
db.prepare("INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, sort_order, last_message_at, created_at) VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)").run(
  c2, 'Bruno Lima', '5511911110002', 'novo', 'loja', 1500, 1, now, now
);
db.prepare("INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, sort_order, last_message_at, created_at) VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)").run(
  c3, 'Carla Souza', '5511911110003', 'qualificacao', 'saude', 3500, 0, now, now
);
db.prepare("INSERT INTO messages (id, contact_id, sender, body, created_at) VALUES (?, ?, 'client', 'Olá, tenho interesse', ?)").run(uid('msg'), c1, now);
db.prepare("INSERT INTO messages (id, contact_id, sender, body, created_at) VALUES (?, ?, 'ai', 'Respondido!', ?)").run(uid('msg'), c2, now);

await test('1.2 Sidebar e Dashboard diferenciam aguardando resposta x total de contatos', () => {
  const m = computeUnifiedMetrics({ days: 30 });
  assert.equal(m.conversations.awaitingReplyCount, 1, 'Somente c1 aguarda resposta');
  assert.equal(m.sidebar.inboxAwaiting, 1);
  assert.equal(m.commercial.negotiationCount, 3);
  assert.equal(m.commercial.negotiationValueBrl, 7000);
});

// ----------------------------------------------------------------------------
// 2. KANBAN TRANSACIONAL, ORDENAÇÃO, HISTÓRICO E SYNC FINANCEIRO
// ----------------------------------------------------------------------------
await test('2.1 Reordenação dentro da mesma coluna persiste sort_order e grava histórico', () => {
  const res = moveKanbanCard({ board: 'commercial', entityId: c2, toStage: 'novo', toIndex: 0 });
  assert.equal(res.ok, true);
  const ordered = db.prepare("SELECT id, sort_order FROM contacts WHERE stage = 'novo' ORDER BY sort_order ASC").all();
  assert.deepEqual(ordered.map((r) => r.id), [c2, c1]);
  const hist = listKanbanHistory({ board: 'commercial', entityId: c2 });
  assert.ok(hist.length >= 1);
});

await test('2.2 Mover negociação para FECHADO não confirma pagamento automaticamente e reduz pipeline aberto', () => {
  const res = moveKanbanCard({ board: 'commercial', entityId: c1, toStage: 'fechado' });
  assert.equal(res.ok, true);
  assert.equal(res.entity.stage, 'fechado');
  assert.ok(res.paymentNotice && res.paymentNotice.includes('pendente'), 'Deve avisar que pagamento segue pendente');
  const m = computeUnifiedMetrics({ days: 30 });
  assert.equal(m.commercial.negotiationCount, 2, 'Fechado sai das negociações abertas');
  assert.equal(m.commercial.negotiationValueBrl, 5000);
  assert.equal(m.commercial.closedDealsCount, 1);
  assert.equal(m.commercial.closedDealsValueBrl, 2000);
  assert.equal(m.finance.receivedBrl, 0, 'Fechar no funil NÃO pode gerar receita recebida!');
  assert.equal(m.finance.billedBrl, 0, 'Sem pedido/título não há faturamento forjado');
});

await test('2.3 Etapa inválida falha com 400 sem corromper banco (base do rollback visual)', () => {
  assert.throws(
    () => moveKanbanCard({ board: 'commercial', entityId: c2, toStage: 'etapa_que_nao_existe' }),
    (err) => err.statusCode === 400
  );
  const check = db.prepare('SELECT stage FROM contacts WHERE id = ?').get(c2);
  assert.equal(check.stage, 'novo', 'Stage permaneceu intacto após falha');
});

await test('2.4 Proteção contra remoção de etapa com leads ativos (409)', () => {
  assert.throws(
    () => updateBoardStages({ kind: 'commercial', stages: [{ id: 'novo', label: 'Novo' }, { id: 'fechado', label: 'Fechado' }] }),
    (err) => err.statusCode === 409
  );
});

let orderId = '';
let orderEntryId = '';
await test('2.5 Criar pedido lança título a receber pendente, concluir pedido não marca como pago, liquidar atualiza tudo', () => {
  const prod = db.prepare("SELECT * FROM products WHERE id = 'prod_kit'").get();
  const stockBefore = Number(prod.stock);
  orderId = uid('ord');
  db.prepare(
    'INSERT INTO orders (id, contact_id, customer_name, product_id, item_name, quantity, total_amount, op_stage, notes, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)'
  ).run(orderId, c1, 'Ana Silva', prod.id, prod.name, 2, 994, 'recebido', 'Pedido teste', now);
  const savedOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  syncOrderToFinance(savedOrder);

  // Move pedido para concluido — NÃO confirma pagamento!
  const mv = moveKanbanCard({ board: 'operational', entityId: orderId, toStage: 'concluido' });
  assert.equal(mv.ok, true);
  assert.equal(mv.entity.op_stage, 'concluido');
  assert.ok(mv.paymentNotice && mv.paymentNotice.includes('pendente'));

  const mBeforePay = computeUnifiedMetrics({ days: 30 });
  const fBeforePay = computeFinancialOverview({ days: 30 });
  assert.equal(mBeforePay.finance.billedBrl, fBeforePay.summary.billedBrl);
  assert.equal(mBeforePay.finance.billedBrl, 994);
  assert.equal(mBeforePay.finance.receivedBrl, 0, 'Concluir pedido não confirma pagamento');
  assert.equal(mBeforePay.finance.arOpenBrl, 994);
  assert.equal(mBeforePay.byContactFinancial[c1].paymentStatus, 'pending');
  assert.equal(mBeforePay.byOrderFinancial[orderId].status, 'pending');

  // Agora confirma pagamento real no Financeiro 3.0
  const finEntry = db.prepare("SELECT * FROM fin_entries WHERE origin_type = 'order' AND (order_id = ? OR origin_ref_id = ?)").get(orderId, orderId);
  orderEntryId = finEntry.id;
  registerEntryPayment(orderEntryId, { amount: 994, method: 'pix' });

  const mAfterPay = computeUnifiedMetrics({ days: 30 });
  const fAfterPay = computeFinancialOverview({ days: 30 });
  assert.equal(mAfterPay.finance.receivedBrl, 994);
  assert.equal(mAfterPay.finance.accountsBalanceBrl, fAfterPay.summary.accountsBalanceBrl);
  assert.equal(mAfterPay.finance.arOpenBrl, 0);
  assert.equal(mAfterPay.byContactFinancial[c1].paymentStatus, 'paid');
  assert.equal(mAfterPay.byOrderFinancial[orderId].status, 'paid');
  assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(prod.id).stock, stockBefore - 2);
});

await test('2.6 Cancelar pedido em aberto cancela título no Financeiro e devolve estoque', () => {
  const prod = db.prepare("SELECT * FROM products WHERE id = 'prod_kit'").get();
  const stockBefore = Number(prod.stock);
  const oid2 = uid('ord');
  db.prepare(
    'INSERT INTO orders (id, contact_id, customer_name, product_id, item_name, quantity, total_amount, op_stage, notes, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)'
  ).run(oid2, c2, 'Bruno Lima', prod.id, prod.name, 3, 1491, 'recebido', '', now);
  db.prepare('UPDATE products SET stock = stock - 3 WHERE id = ?').run(prod.id);
  syncOrderToFinance(db.prepare('SELECT * FROM orders WHERE id = ?').get(oid2));

  const res = moveKanbanCard({ board: 'operational', entityId: oid2, toStage: 'cancelado' });
  assert.equal(res.ok, true);
  assert.equal(res.stockRestored, true);
  assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(prod.id).stock, stockBefore);
  const entry = db.prepare("SELECT status FROM fin_entries WHERE origin_type = 'order' AND (order_id = ? OR origin_ref_id = ?)").get(oid2, oid2);
  assert.equal(entry.status, 'canceled');
});

// ----------------------------------------------------------------------------
// 3. AGENDA — GOOGLE CALENDAR, GOOGLE MEET, CONFLITOS, SYNC BIDIRECIONAL E AGENTES
// ----------------------------------------------------------------------------
const tomorrow = new Date(Date.now() + 86400 * 1000).toISOString().slice(0, 10);

await test('3.1 Sem Google Calendar conectado, criar reunião NUNCA inventa link fictício do Meet', async () => {
  const out = await createMeeting({
    contact_id: c1,
    title: 'Alinhamento sem Google',
    scheduled_at: `${tomorrow}T10:00`,
    duration_minutes: 30,
    create_meet: true,
    send_confirmation: false,
  });
  assert.equal(out.ok, true);
  assert.equal(out.meeting.meet_url, '', 'Nunca deve gerar link Meet falso');
  assert.equal(out.meeting.meet_status, 'unavailable');
  assert.equal(out.googleSynced, false);
});

await test('3.2 Conflito de horário é bloqueado com 409 e duplicação exata é evitada', async () => {
  const dup = await createMeeting({
    contact_id: c1,
    title: 'Alinhamento sem Google',
    scheduled_at: `${tomorrow}T10:00`,
    duration_minutes: 30,
    send_confirmation: false,
  });
  assert.equal(dup.deduplicated, true, 'Duplicata exata deve ser deduplicada');

  await assert.rejects(
    () =>
      createMeeting({
        contact_id: c2,
        title: 'Reunião sobreposta',
        scheduled_at: `${tomorrow}T10:15`,
        duration_minutes: 30,
        send_confirmation: false,
      }),
    (err) => err.statusCode === 409
  );
});

// Mock fiel da API oficial Google OAuth2 + Calendar v3
const fakeGoogleEvents = new Map();
let gSeq = 1;
let forceNewMeetOnPatch = false;

setGoogleCalendarTransportForTests(async (url, options = {}) => {
  const method = (options.method || 'GET').toUpperCase();
  if (url.startsWith('https://oauth2.googleapis.com/token')) {
    return { ok: true, status: 200, data: { access_token: 'ya29.mock_access', refresh_token: '1//mock_refresh', expires_in: 3600 } };
  }
  if (url.startsWith('https://oauth2.googleapis.com/revoke')) {
    return { ok: true, status: 200, data: {} };
  }
  if (url.startsWith('https://www.googleapis.com/oauth2/v2/userinfo')) {
    return { ok: true, status: 200, data: { email: 'vendas@empresa.com' } };
  }
  if (url.includes('/users/me/calendarList')) {
    return {
      ok: true,
      status: 200,
      data: {
        items: [
          { id: 'primary', summary: 'Vendas Principal', primary: true, accessRole: 'owner', timeZone: 'America/Sao_Paulo' },
          { id: 'cal_comercial@group.calendar.google.com', summary: 'Equipe Comercial', primary: false, accessRole: 'writer', timeZone: 'America/Sao_Paulo' },
        ],
      },
    };
  }
  if (url.includes('/freeBusy')) {
    return {
      ok: true,
      status: 200,
      data: {
        calendars: {
          'cal_comercial@group.calendar.google.com': {
            busy: [{ start: `${tomorrow}T15:00:00-03:00`, end: `${tomorrow}T15:30:00-03:00` }],
          },
          primary: { busy: [] },
        },
      },
    };
  }
  if (method === 'GET' && /\/calendars\/[^/]+$/.test(url)) {
    return { ok: true, status: 200, data: { id: 'cal_comercial@group.calendar.google.com', summary: 'Equipe Comercial', timeZone: 'America/Sao_Paulo' } };
  }
  if (method === 'POST' && url.includes('/events?')) {
    const body = JSON.parse(options.body || '{}');
    const gid = `gcal_ev_${gSeq++}`;
    const hasMeetReq = Boolean(body.conferenceData?.createRequest);
    const ev = {
      id: gid,
      etag: `"etag_${gSeq}"`,
      status: 'confirmed',
      summary: body.summary,
      description: body.description,
      start: body.start,
      end: body.end,
      attendees: body.attendees || [],
      extendedProperties: body.extendedProperties,
      htmlLink: `https://calendar.google.com/event?eid=${gid}`,
      hangoutLink: hasMeetReq ? `https://meet.google.com/abc-defg-${gSeq}` : undefined,
    };
    fakeGoogleEvents.set(gid, ev);
    return { ok: true, status: 200, data: ev };
  }
  if (method === 'PATCH' && url.includes('/events/')) {
    const m = url.match(/\/events\/([^?]+)/);
    const gid = decodeURIComponent(m[1]);
    const cur = fakeGoogleEvents.get(gid);
    const body = JSON.parse(options.body || '{}');
    const next = {
      ...cur,
      summary: body.summary ?? cur.summary,
      start: body.start ?? cur.start,
      end: body.end ?? cur.end,
      etag: `"etag_${++gSeq}"`,
      hangoutLink: forceNewMeetOnPatch ? `https://meet.google.com/new-link-${gSeq}` : cur.hangoutLink,
    };
    fakeGoogleEvents.set(gid, next);
    return { ok: true, status: 200, data: next };
  }
  if (method === 'DELETE' && url.includes('/events/')) {
    const m = url.match(/\/events\/([^?]+)/);
    const gid = decodeURIComponent(m[1]);
    const cur = fakeGoogleEvents.get(gid);
    if (cur) fakeGoogleEvents.set(gid, { ...cur, status: 'cancelled' });
    return { ok: true, status: 204, data: null };
  }
  if (method === 'GET' && url.includes('/events?')) {
    return { ok: true, status: 200, data: { items: Array.from(fakeGoogleEvents.values()), nextSyncToken: 'sync_tok_v1' } };
  }
  return { ok: false, status: 404, data: { error: { message: `Mock route not handled: ${method} ${url}` } } };
});

await test('3.3 OAuth2 completo: configurar, gerar authUrl, callback, selecionar calendário e testar', async () => {
  updateGoogleCalendarConfig({
    clientId: 'test-client.apps.googleusercontent.com',
    clientSecret: 'GOCSPX-test-secret',
    redirectUri: 'http://127.0.0.1:4180/api/integrations/google-calendar/callback',
  });
  const auth = buildGoogleOAuthUrl('http://127.0.0.1:4180');
  assert.ok(auth.url.includes('accounts.google.com/o/oauth2/v2/auth'));
  const st = await completeGoogleOAuthCallback({ code: 'auth_code_123', state: auth.state, origin: 'http://127.0.0.1:4180' });
  assert.equal(st.connected, true);
  assert.equal(st.email, 'vendas@empresa.com');

  const cals = await listGoogleCalendars();
  assert.equal(cals.calendars.length, 2);
  selectGoogleCalendar('cal_comercial@group.calendar.google.com');

  const tested = await testGoogleCalendarConnection();
  assert.equal(tested.ok, true);
  assert.equal(tested.calendarSummary, 'Equipe Comercial');
});

await test('3.4 Disponibilidade combina Agenda local + FreeBusy do Google Calendar', async () => {
  const avail = await getAvailability({ date: tomorrow, durationMinutes: 30 });
  assert.equal(avail.ok, true);
  assert.equal(avail.googleChecked, true);
  const slot10 = avail.slots.find((s) => s.time === '10:00');
  const slot15 = avail.slots.find((s) => s.time === '15:00');
  const slot11 = avail.slots.find((s) => s.time === '11:00');
  assert.equal(slot10.available, false, '10:00 ocupado localmente');
  assert.equal(slot15.available, false, '15:00 ocupado no Google Calendar FreeBusy');
  assert.equal(slot11.available, true, '11:00 livre');
});

let gMeetId = '';
let originalMeetUrl = '';
await test('3.5 Criar reunião com Google Calendar gera link real do Google Meet, associa cliente/agente/negociação e registra histórico', async () => {
  const out = await createMeeting({
    contact_id: c2,
    agent_id: 'ag_sdr',
    deal_id: orderId,
    title: 'Demo Comercial Oficial',
    scheduled_at: `${tomorrow}T11:00`,
    duration_minutes: 45,
    attendees: ['bruno@cliente.com'],
    create_meet: true,
    send_confirmation: false,
  });
  assert.equal(out.ok, true);
  assert.equal(out.googleSynced, true);
  assert.ok(out.meeting.google_event_id.startsWith('gcal_ev_'));
  assert.ok(out.meeting.meet_url.startsWith('https://meet.google.com/abc-defg-'));
  assert.equal(out.meeting.meet_status, 'created');
  assert.equal(out.meeting.agent_id, 'ag_sdr');
  assert.equal(out.meeting.deal_id, orderId);
  assert.equal(out.meeting.attendees.length, 1);
  gMeetId = out.meeting.id;
  originalMeetUrl = out.meeting.meet_url;
  const hist = listMeetingHistory(gMeetId);
  assert.ok(hist.some((h) => h.action === 'created'));
});

await test('3.6 Reagendar preserva link Meet existente e quando Google substitui atualiza todas as referências', async () => {
  forceNewMeetOnPatch = false;
  const r1 = await updateMeeting(gMeetId, { scheduled_at: `${tomorrow}T13:00`, send_notification: false });
  assert.equal(r1.ok, true);
  assert.equal(r1.linkChanged, false);
  assert.equal(r1.meeting.meet_url, originalMeetUrl, 'Link Meet deve ser preservado');

  forceNewMeetOnPatch = true;
  const r2 = await updateMeeting(gMeetId, { scheduled_at: `${tomorrow}T14:00`, send_notification: false });
  assert.equal(r2.ok, true);
  assert.equal(r2.linkChanged, true);
  assert.notEqual(r2.meeting.meet_url, originalMeetUrl, 'Novo link deve substituir o anterior');
  forceNewMeetOnPatch = false;
});

await test('3.7 Sincronização bidirecional importa evento externo, aplica edição externa sem duplicar e processa cancelamento', async () => {
  // Injeta evento criado diretamente no Google Calendar
  fakeGoogleEvents.set('gcal_ext_99', {
    id: 'gcal_ext_99',
    etag: '"ext_1"',
    status: 'confirmed',
    summary: 'Reunião criada direto no Google',
    start: { dateTime: `${tomorrow}T16:00:00-03:00` },
    end: { dateTime: `${tomorrow}T16:30:00-03:00` },
    hangoutLink: 'https://meet.google.com/ext-meet-099',
    extendedProperties: { private: { contactId: c3 } },
  });

  const s1 = await syncFromGoogleCalendar();
  assert.equal(s1.ok, true);
  assert.equal(s1.created, 1);

  // Rodar sync de novo sem mudanças NÃO deve duplicar
  const s2 = await syncFromGoogleCalendar();
  assert.equal(s2.created, 0);
  const countExt = db.prepare("SELECT COUNT(*) as c FROM meetings WHERE google_event_id = 'gcal_ext_99'").get().c;
  assert.equal(countExt, 1, 'Evento externo nunca pode duplicar');

  // Edita título no Google e sincroniza
  fakeGoogleEvents.set('gcal_ext_99', {
    ...fakeGoogleEvents.get('gcal_ext_99'),
    etag: '"ext_2"',
    summary: 'Reunião editada no Google',
  });
  const s3 = await syncFromGoogleCalendar();
  assert.equal(s3.updated, 1);
  assert.equal(db.prepare("SELECT title FROM meetings WHERE google_event_id = 'gcal_ext_99'").get().title, 'Reunião editada no Google');

  // Cancela no ZapFlow -> reflete no Google Calendar e na base
  const can = await cancelMeeting(gMeetId, { reason: 'Cliente pediu nova data', sendNotification: false });
  assert.equal(can.ok, true);
  assert.equal(can.meeting.status, 'canceled');
  assert.equal(fakeGoogleEvents.get(can.meeting.google_event_id).status, 'cancelled');
});

await test('3.8 Permissões de agentes são respeitadas (bloqueio 403 quando desativado, ok quando ativado)', async () => {
  updateGoogleCalendarConfig({ automation: { allowAgentsSchedule: false, allowAgentsReadAvailability: false } });
  await assert.rejects(() => getAvailability({ date: tomorrow, actor: 'agent' }), (e) => e.statusCode === 403);
  await assert.rejects(
    () => createMeeting({ contact_id: c3, title: 'Teste agente', scheduled_at: `${tomorrow}T09:00`, send_confirmation: false }, { actor: 'agent' }),
    (e) => e.statusCode === 403
  );

  updateGoogleCalendarConfig({ automation: { allowAgentsSchedule: true, allowAgentsReadAvailability: true } });
  const okAvail = await getAvailability({ date: tomorrow, actor: 'agent' });
  assert.equal(okAvail.ok, true);
  const okMeet = await createMeeting(
    { contact_id: c3, title: 'Agendado por agente', scheduled_at: `${tomorrow}T09:00`, send_confirmation: false },
    { actor: 'agent' }
  );
  assert.equal(okMeet.ok, true);
});

await test('3.9 Desconectar limpa tokens mantendo credenciais OAuth para reconexão', async () => {
  const after = await disconnectGoogleCalendar();
  assert.equal(after.connected, false);
  assert.equal(after.configured, true, 'Client ID e Secret preservados para reconexão rápida');
});

setGoogleCalendarTransportForTests(null);
console.log(`\n✅ FINAL POLISH 01 — ${passed}/${passed} verificações operacionais APROVADAS em base isolada.\n`);
