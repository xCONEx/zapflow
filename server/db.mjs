import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPendingRestore } from './restore.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const DB_PATH = process.env.NODE_ENV === 'test' && process.env.ZAPFLOW_TEST_MEMORY === '1' ? ':memory:' : path.join(DATA_DIR, 'crm.sqlite');
if (DB_PATH !== ':memory:') applyPendingRestore(DATA_DIR);
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    stage TEXT NOT NULL DEFAULT 'novo',
    niche TEXT NOT NULL DEFAULT 'geral',
    deal_value REAL NOT NULL DEFAULT 0,
    dossier_json TEXT NOT NULL DEFAULT '{}',
    recommended_product_id TEXT,
    last_message_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    contact_id TEXT NOT NULL,
    sender TEXT NOT NULL, -- 'client' | 'ai' | 'human' | 'system'
    agent_name TEXT,
    body TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL, -- 'sdr' | 'closer' | 'marketing' | 'followup' | 'support' | 'niche'
    niche TEXT NOT NULL DEFAULT 'geral',
    system_prompt TEXT NOT NULL,
    tools_json TEXT NOT NULL DEFAULT '[]',
    skills_json TEXT NOT NULL DEFAULT '[]',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS workflows (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    nodes_json TEXT NOT NULL,
    edges_json TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Serviço',
    price REAL NOT NULL DEFAULT 0,
    stock INTEGER NOT NULL DEFAULT -1, -- -1 = ilimitado / serviço
    description TEXT NOT NULL DEFAULT '',
    pitch TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS proposals (
    id TEXT PRIMARY KEY,
    contact_id TEXT NOT NULL,
    product_id TEXT,
    title TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    content_md TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft', -- 'draft' | 'sent' | 'accepted' | 'rejected'
    created_at TEXT NOT NULL,
    FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS meetings (
    id TEXT PRIMARY KEY,
    contact_id TEXT NOT NULL,
    title TEXT NOT NULL,
    scheduled_at TEXT NOT NULL,
    meet_url TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'scheduled', -- 'scheduled' | 'done' | 'canceled'
    created_at TEXT NOT NULL,
    FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Insumos',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    contact_id TEXT,
    customer_name TEXT NOT NULL,
    product_id TEXT,
    item_name TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    total_amount REAL NOT NULL DEFAULT 0,
    op_stage TEXT NOT NULL DEFAULT 'recebido', -- 'recebido' | 'preparo' | 'entrega' | 'concluido'
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS expenses (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Operacional',
    amount REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS custom_tools (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL DEFAULT 'GET',
    url TEXT NOT NULL,
    headers_json TEXT NOT NULL DEFAULT '{}',
    body_template TEXT NOT NULL DEFAULT '',
    sample_input TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS consult_knowledge (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    blurb TEXT NOT NULL DEFAULT '',
    site TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    payload_json TEXT NOT NULL DEFAULT '{}',
    hits INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS consult_chats (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT 'Nova consulta',
    preview TEXT NOT NULL DEFAULT '',
    saved INTEGER NOT NULL DEFAULT 0,
    turns_json TEXT NOT NULL DEFAULT '[]',
    focus_json TEXT NOT NULL DEFAULT 'null',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

// Safe migrations for existing SQLite databases
try { db.exec('ALTER TABLE products ADD COLUMN min_stock INTEGER NOT NULL DEFAULT 5'); } catch {}
try { db.exec('ALTER TABLE products ADD COLUMN supplier_id TEXT'); } catch {}
try { db.exec("ALTER TABLE custom_tools ADD COLUMN sample_input TEXT NOT NULL DEFAULT ''"); } catch {}
try { db.exec("ALTER TABLE proposals ADD COLUMN doc_type TEXT NOT NULL DEFAULT 'proposta'"); } catch {}
try { db.exec("ALTER TABLE agents ADD COLUMN skills_json TEXT NOT NULL DEFAULT '[]'"); } catch {}

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    return row.value;
  }
}

export function setSetting(key, value) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, serialized);
}

// Data "YYYY-MM-DD" no fuso da operação. O servidor costuma rodar em UTC, e
// toISOString().slice(0, 10) vira o dia seguinte a partir das 21h de Brasília.
// O fuso é o configurado em Conexões → Agenda (o mesmo da agenda); padrão: São Paulo.
export const OPERATION_TZ = 'America/Sao_Paulo';
export function operationTimezone() {
  const tz = getSetting('google_calendar_config', {})?.automation?.timezone;
  try {
    if (tz) {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return tz;
    }
  } catch {}
  return OPERATION_TZ;
}
export function localDate(d = new Date()) {
  return new Date(d).toLocaleDateString('en-CA', { timeZone: operationTimezone() });
}

/**
 * Dia (AAAA-MM-DD) de um momento, no fuso da operação. Data que já vem pronta passa igual.
 * Cortar o ISO em UTC (created_at.slice(0, 10)) joga para o dia seguinte das 21h à meia-noite de Brasília.
 */
export function localDay(value) {
  if (value == null || value === '') return localDate();
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s.slice(0, 10) : localDate(d);
}

export function uid(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function seedDefaults() {
  if (!getSetting('mcp_token')) {
    setSetting('mcp_token', 'zfw_' + crypto.randomBytes(20).toString('hex'));
  }
  if (!getSetting('ai_config')) {
    setSetting('ai_config', {
      provider: 'openai',
      model: 'gpt-5-mini',
      apiKey: '',
      baseUrl: '',
      autoReply: true,
      autoDossier: true,
    });
  }
  if (!getSetting('active_packs')) {
    setSetting('active_packs', ['advogado', 'nutricionista', 'agencia', 'loja', 'imobiliaria', 'infoprodutor']);
  }
  if (!getSetting('workspace_profile')) {
    setSetting('workspace_profile', {
      businessName: 'Minha Empresa',
      ownerName: 'Você',
      defaultMeetBase: 'https://meet.google.com/new',
      tone: 'Consultivo, direto e humano em português do Brasil',
    });
  }
  if (!getSetting('commercial_stages')) {
    setSetting('commercial_stages', [
      { id: 'novo', label: 'Novo' },
      { id: 'qualificacao', label: 'Em análise' },
      { id: 'proposta', label: 'Proposta' },
      { id: 'reuniao', label: 'Reunião' },
      { id: 'fechado', label: 'Fechado' },
    ]);
  }
  if (!getSetting('operational_stages')) {
    setSetting('operational_stages', [
      { id: 'recebido', label: 'Recebido' },
      { id: 'preparo', label: 'Em andamento' },
      { id: 'entrega', label: 'Pronto / Envio' },
      { id: 'concluido', label: 'Concluído' },
    ]);
  }

  // Seed default agents if empty
  const agentCount = db.prepare('SELECT COUNT(*) as c FROM agents').get().c;
  if (agentCount === 0) {
    const now = new Date().toISOString();
    const defaultAgents = [
      {
        id: 'ag_sdr',
        name: 'Clara · Triagem & SDR',
        role: 'sdr',
        niche: 'geral',
        system_prompt:
          'Você faz o primeiro atendimento no WhatsApp com empatia e objetividade. Descubra a dor real do cliente, urgência e orçamento com no máximo 1 pergunta por vez. Atualize o dossiê do cliente e indique o melhor produto do catálogo.',
        tools: ['update_dossier', 'match_product', 'schedule_meet'],
      },
      {
        id: 'ag_closer',
        name: 'Marcos · Oferta & Proposta',
        role: 'closer',
        niche: 'geral',
        system_prompt:
          'Você analisa o dossiê do cliente e o catálogo de produtos/estoque, monta uma proposta sob medida explicando como resolve a dor específica dele e conduz para fechamento ou reunião no Meet.',
        tools: ['match_product', 'create_proposal', 'check_stock'],
      },
      {
        id: 'ag_followup',
        name: 'Lia · Follow-up & Marketing',
        role: 'followup',
        niche: 'geral',
        system_prompt:
          'Você faz follow-up inteligente baseado no contexto real do dossiê (nunca mande "oi sumiu"). Traga um dado útil, prova social ou condição especial conectada à necessidade do cliente.',
        tools: ['read_dossier', 'send_campaign'],
      },
      {
        id: 'ag_adv',
        name: 'Dr. IA · Triagem & DataJud',
        role: 'niche',
        niche: 'advogado',
        system_prompt:
          'Você acolhe clientes de escritório de advocacia, organiza os fatos para resumo da causa ao advogado (sem dar parecer definitivo nem prometer ganho de causa) e consulta movimentações no DataJud CNJ traduzindo o juridiquês em 2 linhas simples.',
        tools: ['datajud_lookup', 'update_dossier'],
      },
    ];
    const stmt = db.prepare(
      'INSERT INTO agents (id, name, role, niche, system_prompt, tools_json, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)'
    );
    for (const a of defaultAgents) {
      stmt.run(a.id, a.name, a.role, a.niche, a.system_prompt, JSON.stringify(a.tools), now);
    }
  }

  // Seed default visual workflow (React Flow)
  const wfCount = db.prepare('SELECT COUNT(*) as c FROM workflows').get().c;
  if (wfCount === 0) {
    const nodes = [
      { id: 'n1', type: 'default', position: { x: 40, y: 150 }, data: { label: 'Gatilho: Nova mensagem WhatsApp', kind: 'trigger', config: 'Qualquer mensagem recebida via Baileys' } },
      { id: 'n2', type: 'default', position: { x: 310, y: 150 }, data: { label: 'Estudo do Cliente (Dossiê Vivo)', kind: 'dossier', config: 'Extrai dor, orçamento, nicho e intenção' } },
      { id: 'n3', type: 'default', position: { x: 590, y: 40 }, data: { label: 'Agente Triagem & SDR', kind: 'agent', agentId: 'ag_sdr', config: 'Qualifica e faz match com catálogo' } },
      { id: 'n4', type: 'default', position: { x: 590, y: 165 }, data: { label: 'Superpoder de Nicho (DataJud / Nutri / Site)', kind: 'pack', config: 'Executa consulta externa conforme o nicho' } },
      { id: 'n5', type: 'default', position: { x: 590, y: 290 }, data: { label: 'Agente Oferta & Proposta', kind: 'agent', agentId: 'ag_closer', config: 'Gera proposta personalizada + checa estoque' } },
      { id: 'n6', type: 'default', position: { x: 900, y: 100 }, data: { label: 'Agenda Google Meet', kind: 'meeting', config: 'Sugere horário e gera link da reunião' } },
      { id: 'n7', type: 'default', position: { x: 900, y: 245 }, data: { label: 'Agente Follow-up (24h)', kind: 'followup', agentId: 'ag_followup', config: 'Retoma conversa com base no dossiê' } },
    ];
    const edges = [
      { id: 'e1-2', source: 'n1', target: 'n2', animated: true },
      { id: 'e2-3', source: 'n2', target: 'n3', label: 'Lead novo', animated: true },
      { id: 'e2-4', source: 'n2', target: 'n4', label: 'Nº Processo / URL / Anamnese', animated: true },
      { id: 'e2-5', source: 'n2', target: 'n5', label: 'Pediu preço / proposta', animated: true },
      { id: 'e3-6', source: 'n3', target: 'n6', label: 'Qualificado' },
      { id: 'e5-7', source: 'n5', target: 'n7', label: 'Sem resposta' },
    ];
    db.prepare(
      'INSERT INTO workflows (id, name, description, nodes_json, edges_json, active, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
    ).run(
      'wf_main',
      'Fluxo Principal · Atendimento ao Fechamento',
      'Recebe no WhatsApp, estuda o cliente, aciona o pacote do nicho, envia proposta e agenda Meet.',
      JSON.stringify(nodes),
      JSON.stringify(edges),
      new Date().toISOString()
    );
  }

  // Dados de exemplo só nos testes: numa instalação real o CRM começa vazio.
  if (DB_PATH !== ':memory:') return;

  // Seed example products (clearly labeled as examples)
  const prodCount = db.prepare('SELECT COUNT(*) as c FROM products').get().c;
  if (prodCount === 0) {
    const now = new Date().toISOString();
    const prods = [
      ['prod_site', 'Landing Page de Alta Conversão', 'Agência / Sites', 1990, -1, 'Site sob medida, rápido e integrado ao WhatsApp.', 'Ideal para negócios que perdem clientes por não terem site profissional.'],
      ['prod_nutri', 'Acompanhamento Nutricional Trimestral', 'Nutricionista', 750, -1, '3 consultas + plano alimentar personalizado + suporte no WhatsApp.', 'Perfeito para quem busca constância e resultado sustentável.'],
      ['prod_adv', 'Consultoria & Ação Trabalhista / Cível', 'Advocacia', 2500, -1, 'Análise completa de documentos + acompanhamento transparente.', 'Atendimento humanizado com atualizações claras no WhatsApp.'],
      ['prod_kit', 'Kit Automação Comercial (Estoque Exemplo)', 'Loja / Produto', 497, 18, 'Produto físico/digital de exemplo com controle de estoque vivo.', 'Pronta entrega com envio imediato.'],
    ];
    const stmt = db.prepare(
      'INSERT INTO products (id, name, category, price, stock, description, pitch, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)'
    );
    for (const p of prods) stmt.run(...p, now);
  }

  // Seed 2 example contacts so user sees Dossiê Vivo immediately on first open
  const contactCount = db.prepare('SELECT COUNT(*) as c FROM contacts').get().c;
  if (contactCount === 0) {
    const now = new Date().toISOString();
    const c1 = 'cnt_demo1';
    const c2 = 'cnt_demo2';
    db.prepare(
      'INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, recommended_product_id, last_message_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      c1,
      'Mariana Costa (Exemplo)',
      '5511999990001',
      'qualificacao',
      'agencia',
      1990,
      JSON.stringify({
        summary: 'Dona de clínica estética quer refazer o site porque o atual não converte no celular.',
        pain: 'Site lento no 4G e sem botão claro de WhatsApp',
        budget: 'Até R$ 2.500',
        urgency: 'Alta (quer lançar campanha na próxima semana)',
        nextStep: 'Enviar proposta da Landing Page + agendar Meet de 15 min',
        tags: ['quente', 'site', 'clínica'],
      }),
      'prod_site',
      now,
      now
    );
    db.prepare(
      'INSERT INTO messages (id, contact_id, sender, agent_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(uid('msg'), c1, 'client', null, 'Oi! Vi seu trabalho e preciso de um site novo pra minha clínica, o meu atual tá muito feio no celular.', now);
    db.prepare(
      'INSERT INTO messages (id, contact_id, sender, agent_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(uid('msg'), c1, 'ai', 'Clara · Triagem & SDR', 'Oi Mariana! Perfeito — pra eu já te mandar a proposta certa, você quer focar em agendamento direto no WhatsApp e já tem um prazo ideal pra colocar no ar?', now);

    db.prepare(
      'INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, recommended_product_id, last_message_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      c2,
      'Carlos Eduardo (Exemplo)',
      '5521988880002',
      'proposta',
      'advogado',
      2500,
      JSON.stringify({
        summary: 'Cliente quer saber andamento do processo trabalhista e entender se cabe recurso.',
        pain: 'Falta de clareza sobre a última movimentação do processo',
        budget: 'A confirmar',
        urgency: 'Média',
        nextStep: 'Consultar nº CNJ no DataJud e traduzir a última movimentação',
        tags: ['advocacia', 'datajud'],
      }),
      'prod_adv',
      now,
      now
    );
    db.prepare(
      'INSERT INTO messages (id, contact_id, sender, agent_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(uid('msg'), c2, 'client', null, 'Doutor, saiu alguma novidade no meu processo essa semana? Não entendi nada daquele termo conclusos.', now);
  }

  // Seed 1 example supplier, 1 operational order and 1 expense so user sees Caixa & Operação alive
  const supCount = db.prepare('SELECT COUNT(*) as c FROM suppliers').get().c;
  if (supCount === 0) {
    const now = new Date().toISOString();
    db.prepare('INSERT INTO suppliers (id, name, phone, category, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      'sup_demo1',
      'Distribuidora Central (Exemplo)',
      '5511977770001',
      'Insumos & Embalagens',
      'Entrega no dia seguinte para pedidos até 22h.',
      now
    );
    db.prepare("UPDATE products SET min_stock = 5, supplier_id = 'sup_demo1' WHERE id = 'prod_kit'").run();
  }

  const ordCount = db.prepare('SELECT COUNT(*) as c FROM orders').get().c;
  if (ordCount === 0) {
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO orders (id, contact_id, customer_name, product_id, item_name, quantity, total_amount, op_stage, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('ord_demo1', 'cnt_demo1', 'Mariana Costa (Exemplo)', 'prod_kit', 'Kit Automação Comercial (Estoque Exemplo)', 2, 994, 'preparo', 'Prioridade para entrega hoje', now);
  }

  const expCount = db.prepare('SELECT COUNT(*) as c FROM expenses').get().c;
  if (expCount === 0) {
    const now = new Date().toISOString();
    db.prepare('INSERT INTO expenses (id, title, category, amount, created_at) VALUES (?, ?, ?, ?, ?)').run(
      'exp_demo1',
      '5 motoboys do turno (Exemplo)',
      'Motoboy',
      175,
      now
    );
  }
}

seedDefaults();
