/**
 * ZapFlow Financeiro 3.0 — Rotas HTTP (/api/finance/v3/*)
 */
import { db, getSetting, localDate, uid } from './db.mjs';
import { generatePixCharge } from './pix.mjs';
import {
  fromCents,
  getAgentProfitability,
  getAiUsageAnalytics,
  getBudgetStatuses,
  getConsultationCostAnalysis,
  saveBudget,
  setFxRate,
  toCents,
  upsertAiPrice,
} from './ai-metering.mjs';
import {
  commitFinanceImport,
  compareFinancialPeriods,
  computeFinancialOverview,
  createAccountTransfer,
  createContract,
  createFinancialEntry,
  createProjectOrCostCenter,
  generateContractEntries,
  getAccountBalances,
  getCampaignProfitability,
  getClientProfitability,
  getCostOptimization,
  getFinancialForecast,
  getProjectProfitability,
  listContracts,
  logFinanceAudit,
  previewFinanceImport,
  registerEntryPayment,
  registerEntryRefund,
  revertFinanceImport,
} from './finance-v3.mjs';

export function registerFinanceV3Routes(app) {
  // 1. Visão geral consolidada
  app.get('/api/finance/v3/overview', (req, res) => {
    const days = Math.max(1, Math.min(365, Number(req.query.days) || 30));
    const period = String(req.query.period || 'monthly');
    res.json({
      ok: true,
      ...computeFinancialOverview({ days, period }),
      forecast: getFinancialForecast({ horizonDays: 30 }),
      optimization: getCostOptimization({ days }),
      comparison: compareFinancialPeriods({ days }),
    });
  });

  // 2. Lançamentos (Receitas, Despesas, Parcelas, Recorrências, Pagamentos Parciais, Estornos)
  app.get('/api/finance/v3/entries', (req, res) => {
    const type = req.query.type ? String(req.query.type) : null;
    const status = req.query.status ? String(req.query.status) : null;
    let sql = 'SELECT * FROM fin_entries WHERE 1=1';
    const params = [];
    if (type) {
      sql += ' AND entry_type = ?';
      params.push(type);
    }
    if (status) {
      sql += ' AND status = ?';
      params.push(status);
    }
    sql += ' ORDER BY due_date DESC, created_at DESC LIMIT 250';
    const rows = db.prepare(sql).all(...params).map((e) => ({
      ...e,
      amountBrl: fromCents(e.amount_cents),
      paidBrl: fromCents(e.paid_cents),
      openBrl: fromCents(Math.max(0, Number(e.amount_cents) - Number(e.discount_cents) - Number(e.paid_cents))),
      refundedBrl: fromCents(e.refunded_cents),
    }));
    res.json({ ok: true, entries: rows });
  });

  app.post('/api/finance/v3/entries', (req, res) => {
    try {
      res.status(201).json(createFinancialEntry(req.body || {}, { actor: 'owner' }));
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao criar lançamento.' });
    }
  });

  app.post('/api/finance/v3/entries/:id/payment', (req, res) => {
    try {
      res.json(registerEntryPayment(req.params.id, { ...(req.body || {}), actor: 'owner' }));
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao registrar pagamento.' });
    }
  });

  app.post('/api/finance/v3/entries/:id/refund', (req, res) => {
    try {
      res.json(registerEntryRefund(req.params.id, { ...(req.body || {}), actor: 'owner' }));
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao estornar lançamento.' });
    }
  });

  app.delete('/api/finance/v3/entries/:id', (req, res) => {
    const cur = db.prepare('SELECT * FROM fin_entries WHERE id = ?').get(req.params.id);
    if (!cur) return res.status(404).json({ ok: false, error: 'Lançamento não encontrado.' });
    db.prepare("UPDATE fin_entries SET status = 'canceled', updated_at = ? WHERE id = ?").run(new Date().toISOString(), cur.id);
    logFinanceAudit('entry', cur.id, 'cancel', { actor: 'owner', before: cur });
    res.json({ ok: true });
  });

  // 3. Contas financeiras & Transferências
  app.get('/api/finance/v3/accounts', (_req, res) => {
    res.json({ ok: true, accounts: getAccountBalances() });
  });

  app.post('/api/finance/v3/accounts', (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ ok: false, error: 'Informe o nome da conta.' });
    const id = uid('acc');
    const now = new Date().toISOString();
    db.prepare('INSERT INTO fin_accounts (id, name, kind, currency, initial_balance_cents, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(
      id,
      name,
      String(b.kind || 'checking'),
      String(b.currency || 'BRL').toUpperCase(),
      b.initial_balance_cents !== undefined ? Math.round(Number(b.initial_balance_cents)) : toCents(b.initialBalance || 0),
      now
    );
    logFinanceAudit('account', id, 'create', { actor: 'owner', after: { name } });
    res.status(201).json({ ok: true, accounts: getAccountBalances() });
  });

  app.post('/api/finance/v3/transfers', (req, res) => {
    try {
      res.status(201).json(createAccountTransfer({ ...(req.body || {}), actor: 'owner' }));
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao transferir.' });
    }
  });

  // 4. Contratos
  app.get('/api/finance/v3/contracts', (_req, res) => {
    res.json({ ok: true, contracts: listContracts() });
  });

  app.post('/api/finance/v3/contracts', (req, res) => {
    try {
      res.status(201).json(createContract(req.body || {}, { actor: 'owner' }));
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao criar contrato.' });
    }
  });

  app.patch('/api/finance/v3/contracts/:id', (req, res) => {
    const cur = db.prepare('SELECT * FROM fin_contracts WHERE id = ?').get(req.params.id);
    if (!cur) return res.status(404).json({ ok: false, error: 'Contrato não encontrado.' });
    const b = req.body || {};
    const now = new Date().toISOString();
    db.prepare('UPDATE fin_contracts SET status = ?, notes = ?, auto_renew = ?, updated_at = ? WHERE id = ?').run(
      b.status !== undefined ? String(b.status) : cur.status,
      b.notes !== undefined ? String(b.notes) : cur.notes,
      b.auto_renew !== undefined ? (b.auto_renew ? 1 : 0) : cur.auto_renew,
      now,
      cur.id
    );
    logFinanceAudit('contract', cur.id, 'update', { actor: 'owner', before: cur, after: b });
    res.json({ ok: true, contract: listContracts().find((c) => c.id === cur.id) });
  });

  app.post('/api/finance/v3/contracts/:id/generate-entries', (req, res) => {
    try {
      res.json(generateContractEntries(req.params.id, { actor: 'owner' }));
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao gerar parcelas.' });
    }
  });

  // 5. Projetos & Centros de Custo + Rentabilidade consolidada
  app.get('/api/finance/v3/projects', (req, res) => {
    const days = Number(req.query.days) || 90;
    res.json({ ok: true, projects: getProjectProfitability({ days }) });
  });

  app.post('/api/finance/v3/projects', (req, res) => {
    try {
      res.status(201).json(createProjectOrCostCenter(req.body || {}, { actor: 'owner' }));
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao criar projeto.' });
    }
  });

  app.get('/api/finance/v3/profitability', (req, res) => {
    const days = Math.max(1, Math.min(365, Number(req.query.days) || 30));
    res.json({
      ok: true,
      days,
      agents: getAgentProfitability({ days }),
      projects: getProjectProfitability({ days }),
      campaigns: getCampaignProfitability({ days }),
      clients: getClientProfitability({ days }),
    });
  });

  // 6. Pix Evoluído (distingue geração de QR Code de confirmação real de pagamento!)
  app.get('/api/finance/v3/pix-charges', (_req, res) => {
    const rows = db.prepare('SELECT * FROM fin_pix_charges ORDER BY created_at DESC LIMIT 80').all().map((p) => ({
      ...p,
      amountBrl: fromCents(p.amount_cents),
      paidBrl: fromCents(p.paid_cents),
    }));
    res.json({ ok: true, charges: rows });
  });

  app.post('/api/finance/v3/pix-charges', async (req, res) => {
    const b = req.body || {};
    const pixCfg = getSetting('pix_config', { key: '', merchantName: 'ZAPFLOW', city: 'SAO PAULO' });
    const key = String(b.pix_key || pixCfg.key || '').trim();
    const amount = Number(b.amount || 0);
    if (!key) return res.status(400).json({ ok: false, error: 'Configure sua chave Pix primeiro.' });
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ ok: false, error: 'Informe um valor maior que zero.' });

    const id = uid('pixc');
    const pix = await generatePixCharge({
      key,
      merchantName: pixCfg.merchantName || 'ZAPFLOW',
      city: pixCfg.city || 'SAO PAULO',
      amount,
      txid: id, // o mesmo id da cobrança, sem "_": dá para achar no extrato
      description: b.description || 'Cobrança ZapFlow',
    });
    if (!pix.ok) return res.status(400).json(pix);

    const now = new Date().toISOString();
    const amountCents = toCents(amount);
    // Cria lançamento a receber pendente (NUNCA pago!) caso não exista entry_id
    let entryId = b.entry_id || null;
    if (!entryId) {
      const created = createFinancialEntry(
        {
          entry_type: 'income',
          title: b.description || 'Cobrança Pix',
          category_id: 'cat_sales',
          category_name: 'Vendas & Pedidos',
          amount_cents: amountCents,
          due_date: b.due_date || localDate(),
          contact_id: b.contact_id || null,
          order_id: b.order_id || null,
          origin_type: 'pix',
          status: 'pending',
        },
        { actor: 'owner' }
      );
      entryId = created.entries[0]?.id || null;
    }

    db.prepare(
      `INSERT INTO fin_pix_charges (id, entry_id, order_id, contact_id, amount_cents, paid_cents, pix_key, br_code, txid, description, status, due_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'qr_generated', ?, ?, ?)`
    ).run(id, entryId, b.order_id || null, b.contact_id || null, amountCents, key, pix.brCode, pix.txid || '', pix.description || '', b.due_date || localDate(), now, now);

    logFinanceAudit('pix_charge', id, 'qr_generated', { actor: 'owner', after: { amountCents, entryId } });
    res.status(201).json({
      ok: true,
      charge: { ...db.prepare('SELECT * FROM fin_pix_charges WHERE id = ?').get(id), amountBrl: fromCents(amountCents), paidBrl: 0 },
      pix,
    });
  });

  app.post('/api/finance/v3/pix-charges/:id/confirm', (req, res) => {
    const ch = db.prepare('SELECT * FROM fin_pix_charges WHERE id = ?').get(req.params.id);
    if (!ch) return res.status(404).json({ ok: false, error: 'Cobrança Pix não encontrada.' });
    const b = req.body || {};
    const remaining = Math.max(0, Number(ch.amount_cents) - Number(ch.paid_cents));
    if (remaining === 0) return res.status(400).json({ ok: false, error: 'Cobrança já liquidada.' });
    const payCents = b.amount !== undefined && b.amount !== '' ? toCents(b.amount) : remaining;
    if (!(payCents > 0)) return res.status(400).json({ ok: false, error: 'Valor de confirmação inválido.' });
    if (payCents > remaining) {
      return res.status(400).json({ ok: false, error: `Valor (R$ ${fromCents(payCents).toFixed(2)}) maior que o saldo da cobrança (R$ ${fromCents(remaining).toFixed(2)}).` });
    }

    const now = new Date().toISOString();
    const nextPaid = Number(ch.paid_cents) + payCents;
    const nextStatus = nextPaid >= Number(ch.amount_cents) ? 'confirmed' : 'partial';

    // O pagamento entra no lançamento ligado à cobrança, sem contar duas vezes: se parte (ou tudo)
    // já foi dado como pago no Financeiro, só o que falta é lançado. Lançamento cancelado ou estornado
    // bloqueia: a cobrança não vira "confirmada" com o caixa errado.
    let entryPaidCents = 0;
    if (ch.entry_id) {
      const entry = db.prepare('SELECT status, amount_cents, discount_cents, paid_cents FROM fin_entries WHERE id = ?').get(ch.entry_id);
      if (!entry || ['canceled', 'refunded'].includes(entry.status)) {
        return res.status(409).json({
          ok: false,
          error: 'O lançamento desta cobrança está cancelado ou estornado. Reabra o lançamento no Financeiro antes de confirmar o Pix.',
        });
      }
      const entryOpen = Math.max(0, Number(entry.amount_cents) - Number(entry.discount_cents) - Number(entry.paid_cents));
      entryPaidCents = Math.min(payCents, entryOpen);
    }

    try {
      db.exec('BEGIN');
      if (entryPaidCents > 0) {
        registerEntryPayment(ch.entry_id, {
          amount_cents: entryPaidCents,
          method: 'pix',
          note: b.note || 'Confirmação manual auditável de Pix',
          actor: 'owner',
        });
      }
      db.prepare('UPDATE fin_pix_charges SET paid_cents = ?, status = ?, confirmed_at = ?, confirmation_source = ?, updated_at = ? WHERE id = ?').run(
        nextPaid,
        nextStatus,
        nextStatus === 'confirmed' ? now : ch.confirmed_at,
        String(b.source || 'manual'),
        now,
        ch.id
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      return res.status(409).json({ ok: false, error: `Não foi possível confirmar o Pix: ${err.message}` });
    }
    logFinanceAudit('pix_charge', ch.id, 'confirm', {
      actor: 'owner',
      after: { payCents, nextStatus, entryPaidCents, alreadyPaidInEntry: payCents - entryPaidCents },
    });
    res.json({ ok: true, charge: { ...db.prepare('SELECT * FROM fin_pix_charges WHERE id = ?').get(ch.id), amountBrl: fromCents(ch.amount_cents), paidBrl: fromCents(nextPaid) } });
  });

  // 7. Consumo de IA, Tabela de Preços Versionada, Câmbio & Orçamentos
  app.get('/api/finance/v3/ai/usage', (req, res) => {
    const days = Math.max(1, Math.min(365, Number(req.query.days) || 30));
    res.json({
      ok: true,
      ...getAiUsageAnalytics({
        days,
        provider: req.query.provider ? String(req.query.provider) : null,
        model: req.query.model ? String(req.query.model) : null,
        module: req.query.module ? String(req.query.module) : null,
        agentId: req.query.agentId ? String(req.query.agentId) : null,
        projectId: req.query.projectId ? String(req.query.projectId) : null,
      }),
      consultation: getConsultationCostAnalysis({ days }),
      agentProfitability: getAgentProfitability({ days }),
    });
  });

  app.get('/api/finance/v3/ai/prices', (_req, res) => {
    const prices = db.prepare('SELECT * FROM ai_price_table WHERE active = 1 ORDER BY provider, model_pattern, effective_from DESC').all();
    const fx = db.prepare('SELECT * FROM ai_fx_rates ORDER BY effective_at DESC LIMIT 20').all();
    res.json({ ok: true, prices, fx });
  });

  app.post('/api/finance/v3/ai/prices', (req, res) => {
    try {
      const saved = upsertAiPrice(req.body || {});
      logFinanceAudit('ai_price', saved.id, 'upsert', { actor: 'owner', after: saved });
      res.status(201).json({ ok: true, price: saved });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao salvar preço.' });
    }
  });

  app.post('/api/finance/v3/ai/fx', (req, res) => {
    try {
      const fx = setFxRate({
        fromCurrency: req.body?.fromCurrency || 'USD',
        rate: req.body?.rate,
        source: req.body?.source || 'manual',
      });
      res.status(201).json({ ok: true, fx });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao salvar câmbio.' });
    }
  });

  app.get('/api/finance/v3/ai/budgets', (_req, res) => {
    res.json({ ok: true, budgets: getBudgetStatuses() });
  });

  app.post('/api/finance/v3/ai/budgets', (req, res) => {
    try {
      const budget = saveBudget(req.body || {});
      logFinanceAudit('budget', budget?.id || 'new', 'save', { actor: 'owner', after: budget });
      res.status(201).json({ ok: true, budget, budgets: getBudgetStatuses() });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao salvar orçamento.' });
    }
  });

  app.delete('/api/finance/v3/ai/budgets/:id', (req, res) => {
    db.prepare('UPDATE ai_budgets SET active = 0, updated_at = ? WHERE id = ?').run(new Date().toISOString(), req.params.id);
    logFinanceAudit('budget', req.params.id, 'deactivate', { actor: 'owner' });
    res.json({ ok: true, budgets: getBudgetStatuses() });
  });

  // 8. Importação Financeira (CSV / XLSX / OFX) & Conciliação
  app.post('/api/finance/v3/imports/preview', (req, res) => {
    try {
      const prev = previewFinanceImport(req.body || {});
      res.json({ ...prev, allRows: undefined });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao analisar extrato.' });
    }
  });

  app.post('/api/finance/v3/imports/commit', (req, res) => {
    try {
      res.status(201).json(commitFinanceImport({ ...(req.body || {}), actor: 'owner' }));
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao importar extrato.' });
    }
  });

  app.post('/api/finance/v3/imports/:id/revert', (req, res) => {
    try {
      res.json(revertFinanceImport(req.params.id, { actor: 'owner' }));
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Erro ao desfazer importação.' });
    }
  });

  app.post('/api/finance/v3/reconcile', (req, res) => {
    const entryId = String(req.body?.entryId || '');
    const cur = db.prepare('SELECT * FROM fin_entries WHERE id = ?').get(entryId);
    if (!cur) return res.status(404).json({ ok: false, error: 'Lançamento não encontrado.' });
    db.prepare('UPDATE fin_entries SET reconciled = 1, updated_at = ? WHERE id = ?').run(new Date().toISOString(), cur.id);
    logFinanceAudit('entry', cur.id, 'reconcile', { actor: 'owner' });
    res.json({ ok: true });
  });

  // 9. Auditoria Financeira
  app.get('/api/finance/v3/audit', (_req, res) => {
    const logs = db.prepare('SELECT * FROM fin_audit_log ORDER BY created_at DESC LIMIT 100').all();
    res.json({ ok: true, logs });
  });
}
