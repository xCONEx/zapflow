import React, { useCallback, useEffect, useState } from 'react';
import { Building2, Check, ChevronRight, Copy, ExternalLink, Link2, MessageSquare } from 'lucide-react';

export type SalesPlatform = 'cakto' | 'kiwify' | 'hotmart';
type Provider = SalesPlatform;
type Kind = 'approved' | 'pix' | 'abandoned' | 'refused' | 'refund';
interface Link { name: string; url: string }
interface Config {
  configured: Record<Provider, boolean>;
  lastEvent: Record<Provider, string | null>;
  messages: Record<Kind, { enabled: boolean; text: string }>;
  labels: Record<Kind, string>;
  links: Link[];
  events: { id: string; provider: string; kind: Kind; product: string; amount_cents: number | null; created_at: string; name: string | null }[];
}

export const SALES_PLATFORMS: { id: Provider; name: string; summary: string; mono: string; secret: string; panel: string; steps: string[]; note?: string }[] = [
  {
    id: 'cakto', name: 'Cakto', summary: 'Vendas, Pix, abandono e reembolso direto na conversa, por empresa.', mono: 'CK', secret: 'Secret do webhook', panel: 'https://app.cakto.com.br/dashboard/apps',
    steps: ['No painel da Cakto, abra os apps e crie um Webhook.', 'Cole a URL abaixo e marque os eventos de compra, Pix, abandono e reembolso.', 'Copie o secret que a Cakto gerar, cole aqui e salve.'],
  },
  {
    id: 'kiwify', name: 'Kiwify', summary: 'Infoprodutos: aviso de compra e recuperação de venda por webhook.', mono: 'KW', secret: 'Token do webhook', panel: 'https://dashboard.kiwify.com.br',
    steps: ['No painel da Kiwify, abra Apps → Webhooks e crie um novo.', 'Cole a URL abaixo, defina um token longo e marque os eventos.', 'Cole o mesmo token aqui, salve e use Testar Webhook na Kiwify.'],
    note: 'Confira no teste se nome e telefone do comprador aparecem: a documentação não detalha esses campos.',
  },
  {
    id: 'hotmart', name: 'Hotmart', summary: 'Compras e carrinho abandonado por webhook. Ainda sem teste real.', mono: 'HM', secret: 'Hottok', panel: 'https://app.hotmart.com',
    steps: ['No painel da Hotmart, abra Ferramentas → Webhook e cadastre uma configuração (versão 2.0).', 'Cole a URL abaixo e marque os eventos de compra e abandono de carrinho.', 'Copie o Hottok da sua conta, cole aqui, salve e envie um teste.'],
    note: 'Ainda não conferido com um envio real. Faça o teste e veja se o evento aparece abaixo com o nome do comprador.',
  },
];

async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Erro HTTP ${res.status}`);
  return json as T;
}

const money = (cents: number | null) => (cents === null ? '' : (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));

export const CheckoutView: React.FC<{ provider: SalesPlatform; onToast: (m: string) => void }> = ({ provider, onToast }) => {
  const [companies, setCompanies] = useState<{ id: string; name: string }[]>([]);
  const [company, setCompany] = useState('');
  const [config, setConfig] = useState<Config | null>(null);
  const [secret, setSecret] = useState('');
  const [open, setOpen] = useState<'' | 'links' | 'messages'>('');
  const [error, setError] = useState('');
  const fail = useCallback((e: unknown) => setError(e instanceof Error ? e.message : 'Falha na operação.'), []);

  useEffect(() => {
    api<{ companies: { id: string; name: string; active: number }[] }>('/api/companies')
      .then((o) => {
        const active = o.companies.filter((c) => c.active);
        setCompanies(active);
        setCompany(active[0]?.id || '');
      })
      .catch(fail);
  }, [fail]);

  const load = useCallback(async () => {
    if (!company) return;
    try {
      setConfig(await api<Config>(`/api/checkout/${company}`));
    } catch (err) {
      fail(err);
    }
  }, [company, fail]);
  useEffect(() => { setConfig(null); load(); }, [load]);
  useEffect(() => { setSecret(''); setError(''); }, [company, provider]);

  const save = async (body: unknown, done: string) => {
    setError('');
    try {
      await api(`/api/checkout/${company}`, 'PUT', body);
      setSecret('');
      await load();
      onToast(done);
    } catch (err) {
      fail(err);
    }
  };

  const setMessage = (kind: Kind, patch: Partial<{ enabled: boolean; text: string }>) =>
    config && setConfig({ ...config, messages: { ...config.messages, [kind]: { ...config.messages[kind], ...patch } } });
  const setLink = (index: number, patch: Partial<Link>) =>
    config && setConfig({ ...config, links: config.links.map((l, i) => (i === index ? { ...l, ...patch } : l)) });

  const current = SALES_PLATFORMS.find((p) => p.id === provider)!;
  const url = `${window.location.origin}/api/checkout-hook/${provider}/${company}`;
  const local = ['127.0.0.1', 'localhost'].includes(window.location.hostname);
  const copy = () => navigator.clipboard.writeText(url).then(() => onToast('URL copiada'), () => onToast('Não foi possível copiar'));

  return (
    <div className="sys-section">
      <nav className="sys-group-grid" aria-label="Empresa">
        {companies.map((c) => (
          <button type="button" key={c.id} className={`sys-group-card ${c.id === company ? 'active' : ''}`} onClick={() => setCompany(c.id)}>
            <span className="sys-icon-chip"><Building2 size={17} /></span>
            <span className="sys-group-meta"><strong>{c.name}</strong></span>
          </button>
        ))}
      </nav>

      {error && <p className="proposal-error" role="alert">{error}</p>}
      {local && (
        <div className="sys-test-banner err" role="alert">
          <span>Neste computador as plataformas não conseguem entregar eventos: o endereço precisa ser público, com HTTPS. Os links de pagamento já funcionam.</span>
        </div>
      )}

      {config && (
        <>
          <section className="sys-detail-card">
            <div className="sys-detail-head">
              <span className="sys-brand-tile lg">{current.mono}</span>
              <div className="sys-detail-info">
                <div className="sys-detail-title-row">
                  <h3>{current.name}</h3>
                  {config.lastEvent[provider] ? <span className="selo selo-ok">funcionando</span> : config.configured[provider] ? <span className="selo">aguardando o primeiro evento</span> : <span className="selo selo-alerta">não configurado</span>}
                </div>
                <a href={current.panel} target="_blank" rel="noreferrer" className="sys-ext-link">Abrir o painel <ExternalLink size={13} /></a>
              </div>
            </div>
            <ol className="emp-steps">{current.steps.map((s) => <li key={s}>{s}</li>)}</ol>
            {current.note && <small>{current.note}</small>}
            <div className="sys-webhook-bar">
              <span>URL</span>
              <code className="mono">{url}</code>
              <button type="button" className="btn" onClick={copy}><Copy size={13} /> Copiar</button>
            </div>
            <form className="emp-inline" onSubmit={(e) => { e.preventDefault(); if (secret.trim()) save({ secrets: { [provider]: secret } }, `${current.name} salvo`); }}>
              <input className="input" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)}
                placeholder={config.configured[provider] ? `${current.secret} salvo. Preencha só para trocar.` : current.secret} />
              <button type="submit" className="btn btn-acao" disabled={!secret.trim()}>Salvar</button>
            </form>
          </section>

          <section className={`sys-expand ${open === 'links' ? 'open' : ''}`}>
            <button type="button" className="sys-expand-head" onClick={() => setOpen(open === 'links' ? '' : 'links')}>
              <span className="sys-expand-left">
                <span className="sys-icon-chip sm"><Link2 size={15} /></span>
                <span><strong>Links de pagamento</strong><small>{config.links.length} cadastrado(s) · aparecem em “Cobrar…” no atendimento</small></span>
              </span>
              <ChevronRight size={16} className="sys-chev" />
            </button>
            {open === 'links' && (
              <div className="sys-expand-body emp-form">
                {config.links.map((l, i) => (
                  <div className="emp-inline" key={i}>
                    <input className="input" placeholder="Nome (ex.: Sinal de gravação)" value={l.name} onChange={(e) => setLink(i, { name: e.target.value })} />
                    <input className="input" placeholder="https://…" value={l.url} onChange={(e) => setLink(i, { url: e.target.value })} />
                    <button type="button" className="btn" onClick={() => setConfig({ ...config, links: config.links.filter((_, x) => x !== i) })}>Remover</button>
                  </div>
                ))}
                <div className="emp-actions">
                  <button type="button" className="btn" onClick={() => setConfig({ ...config, links: [...config.links, { name: '', url: '' }] })}>Adicionar link</button>
                  <button type="button" className="btn btn-acao" onClick={() => save({ links: config.links }, 'Links salvos')}>Salvar links</button>
                </div>
                <small>Só são salvos links com nome e começando com https://.</small>
              </div>
            )}
          </section>

          <section className={`sys-expand ${open === 'messages' ? 'open' : ''}`}>
            <button type="button" className="sys-expand-head" onClick={() => setOpen(open === 'messages' ? '' : 'messages')}>
              <span className="sys-expand-left">
                <span className="sys-icon-chip sm"><MessageSquare size={15} /></span>
                <span><strong>Mensagens automáticas</strong><small>{Object.values(config.messages).filter((m) => m.enabled).length} ligada(s) · valem para as três plataformas</small></span>
              </span>
              <ChevronRight size={16} className="sys-chev" />
            </button>
            {open === 'messages' && (
              <div className="sys-expand-body emp-form">
                <small>Variáveis: {'{nome} {produto} {valor} {link} {pix}'}. Em número conectado por QR Code, disparo automático aumenta o risco de bloqueio.</small>
                {(Object.keys(config.messages) as Kind[]).map((kind) => (
                  <div key={kind} className="emp-form">
                    <label><input type="checkbox" checked={config.messages[kind].enabled} onChange={(e) => setMessage(kind, { enabled: e.target.checked })} /> {config.labels[kind]}</label>
                    <textarea className="textarea" rows={2} value={config.messages[kind].text} onChange={(e) => setMessage(kind, { text: e.target.value })} />
                  </div>
                ))}
                <div className="emp-actions">
                  <button type="button" className="btn btn-acao" onClick={() => save({ messages: config.messages }, 'Mensagens salvas')}>Salvar mensagens</button>
                </div>
              </div>
            )}
          </section>

          {config.events.length > 0 && <h3>Últimos eventos</h3>}
          {config.events.map((ev) => (
            <div key={ev.id} className="emp-row">
              <div>
                <strong>{config.labels[ev.kind]}</strong>
                <small>{[ev.name || 'sem telefone', ev.product, money(ev.amount_cents)].filter(Boolean).join(' · ')}</small>
              </div>
              <small>{ev.provider} · {new Date(ev.created_at).toLocaleString('pt-BR')}</small>
            </div>
          ))}
        </>
      )}
    </div>
  );
};
