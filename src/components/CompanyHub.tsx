import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Building2, LogOut, Paperclip, Send, UserRound, X } from 'lucide-react';
import { ZapFlowLogo } from './ZapFlowLogo';
import type { AuthUser } from './AuthGate';

interface Company { id: string; name: string; keywords?: string; about?: string; tone?: string; active?: number }
interface Conversation { contactId: string; name: string; phone: string; companyId: string | null; lastBody: string; lastAt: string; currentCompanyId: string | null; unread: number }
interface Message { id: string; sender: string; agent_name: string | null; body: string; created_at: string; media: { type: string; name: string; url: string } | null; mediaError: string | null }
interface Backup { name: string; createdAt: string; dbBytes: number }
interface Member { id: string; name: string; email: string; role: string; companyIds: string[] }
interface Inbox { isOwner: boolean; companies: Company[]; allCompanies: Company[]; conversations: Conversation[] }

async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Erro HTTP ${res.status}`);
  return json as T;
}

const message = (err: unknown) => (err instanceof Error ? err.message : 'Falha na operação.');
const keyOf = (c: Conversation) => `${c.contactId}|${c.companyId || ''}`;

const Attachment: React.FC<{ media: NonNullable<Message['media']> }> = ({ media }) => {
  if (media.type === 'image') return <a href={media.url} target="_blank" rel="noreferrer"><img className="emp-media" src={media.url} alt={media.name} /></a>;
  if (media.type === 'audio') return <audio controls preload="none" src={media.url} />;
  if (media.type === 'video') return <video className="emp-media" controls preload="metadata" src={media.url} />;
  return <a href={media.url} download={media.name}>Baixar {media.name}</a>;
};

const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
    reader.readAsDataURL(file);
  });

const InboxView: React.FC<{ onError: (m: string) => void }> = ({ onError }) => {
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [alerts, setAlerts] = useState(() => typeof Notification !== 'undefined' && Notification.permission === 'granted');
  const lastUnread = useRef<number | null>(null);
  const [links, setLinks] = useState<Record<string, { name: string; url: string }[]>>({});
  useEffect(() => {
    api<{ links: Record<string, { name: string; url: string }[]> }>('/api/company-inbox/links').then((o) => setLinks(o.links)).catch(() => {});
  }, []);
  const unread = inbox?.conversations.reduce((sum, c) => sum + c.unread, 0) || 0;

  useEffect(() => {
    if (!inbox) return;
    if (alerts && lastUnread.current !== null && unread > lastUnread.current) {
      new Notification('ZapFlow', { body: 'Nova mensagem no atendimento.' });
    }
    lastUnread.current = unread;
    const title = document.title.replace(/^\(\d+\) /, '');
    document.title = unread ? `(${unread}) ${title}` : title;
  }, [inbox, unread, alerts]);

  const conversation = inbox?.conversations.find((c) => keyOf(c) === selected) || null;
  const nameOf = (id: string | null) => (id ? inbox?.allCompanies.find((c) => c.id === id)?.name || 'Empresa inativa' : 'Triagem');

  const load = useCallback(async () => {
    try {
      setInbox(await api<Inbox>('/api/company-inbox'));
      if (selected) {
        const [contact, company] = selected.split('|');
        const out = await api<{ messages: Message[] }>(`/api/company-inbox/messages?contact=${encodeURIComponent(contact)}&company=${encodeURIComponent(company)}`);
        setMessages(out.messages);
      }
    } catch (err) {
      onError(message(err));
    }
  }, [selected, onError]);

  useEffect(() => {
    setMessages([]);
    setText('');
    setFile(null);
    load();
    const timer = window.setInterval(load, 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    onError('');
    try {
      await fn();
      await load();
    } catch (err) {
      onError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    if (!conversation || (!text.trim() && !file)) return;
    if (file && file.size > 7 * 1024 * 1024) return onError('O anexo deve ter até 7 MB.');
    act(async () => {
      const out = await api<{ sent: boolean; reason: string | null }>('/api/company-inbox/send', 'POST', {
        contactId: conversation.contactId,
        companyId: conversation.companyId,
        text,
        attachment: file ? { name: file.name, dataUrl: await readFile(file) } : undefined,
      });
      setText('');
      setFile(null);
      if (!out.sent) onError(`Registrada no histórico, mas não enviada pelo WhatsApp: ${out.reason || 'sem conexão'}`);
    });
  };

  const transfer = (to: string) => {
    if (!conversation || !to) return;
    act(async () => {
      await api('/api/company-inbox/transfer', 'POST', { contactId: conversation.contactId, from: conversation.companyId, to });
      setSelected('');
    });
  };

  if (!inbox) return <p>Carregando atendimentos…</p>;
  const visible = inbox.conversations.filter((c) => filter === 'all' || (c.companyId || 'triage') === filter);

  return (
    <div className="emp-inbox">
      <div className="emp-list">
        <select className="input" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filtrar por empresa">
          <option value="all">Todas as empresas</option>
          {inbox.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          {inbox.isOwner && <option value="triage">Triagem</option>}
        </select>
        {!alerts && typeof Notification !== 'undefined' && (
          <button type="button" className="btn" onClick={() => Notification.requestPermission().then((p) => setAlerts(p === 'granted'))}><Bell size={14} /> Ativar avisos</button>
        )}
        {visible.length === 0 && <p className="emp-empty">Nenhuma conversa.</p>}
        {visible.map((c) => (
          <button type="button" key={keyOf(c)} className={`emp-item ${selected === keyOf(c) ? 'active' : ''}`} onClick={() => setSelected(keyOf(c))}>
            <strong>{c.name} {c.unread > 0 && <span className="emp-unread">{c.unread}</span>}</strong>
            <span className="emp-tag">{nameOf(c.companyId)}</span>
            <small>{c.lastBody}</small>
          </button>
        ))}
      </div>
      <div className="emp-thread">
        {!conversation ? (
          <p className="emp-empty">Escolha uma conversa.</p>
        ) : (
          <>
            <div className="emp-thread-head">
              <div>
                <strong>{conversation.name}</strong> <span className="mono">{conversation.phone}</span>
              </div>
              <select className="input" value="" disabled={busy} onChange={(e) => transfer(e.target.value)} aria-label="Transferir para outra empresa">
                <option value="">Transferir para…</option>
                {inbox.allCompanies.filter((c) => c.id !== conversation.companyId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div className="emp-messages">
              {messages.map((m) => (
                <div key={m.id} className={`emp-msg is-${m.sender}`}>
                  {m.agent_name && <small>{m.agent_name}</small>}
                  {m.media && <Attachment media={m.media} />}
                  {m.mediaError && <small>{m.mediaError}</small>}
                  {!(m.media && /^\[(Imagem|Áudio|Vídeo|Documento)\]$/.test(m.body)) && <span>{m.body}</span>}
                </div>
              ))}
            </div>
            {conversation.companyId ? (
              <form className="emp-composer" onSubmit={send}>
                <label className="btn" title="Anexar arquivo (até 7 MB)">
                  <Paperclip size={14} />
                  <input type="file" hidden onChange={(e) => { setFile(e.target.files?.[0] || null); e.target.value = ''; }} />
                </label>
                {file && <button type="button" className="btn" onClick={() => setFile(null)} title="Remover anexo">{file.name.slice(0, 20)} <X size={12} /></button>}
                {(links[conversation.companyId]?.length || 0) > 0 && (
                  <select className="input emp-links" value="" aria-label="Inserir link de pagamento" onChange={(e) => e.target.value && setText((t) => `${t} ${e.target.value}`.trim())}>
                    <option value="">Cobrar…</option>
                    {links[conversation.companyId].map((l) => <option key={l.url} value={`${l.name}: ${l.url}`}>{l.name}</option>)}
                  </select>
                )}
                <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder={`Responder por ${nameOf(conversation.companyId)}`} />
                <button type="submit" className="btn btn-acao" disabled={busy || (!text.trim() && !file)}><Send size={14} /> Enviar</button>
              </form>
            ) : (
              <p className="emp-empty">Em triagem: transfira para uma empresa para responder.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
};

const emptyCompany = { name: '', keywords: '', about: '', tone: '' };

const CompaniesView: React.FC<{ onError: (m: string) => void }> = ({ onError }) => {
  const [list, setList] = useState<Company[]>([]);
  const [form, setForm] = useState(emptyCompany);
  const [editing, setEditing] = useState('');
  const load = useCallback(() => api<{ companies: Company[] }>('/api/companies').then((o) => setList(o.companies)).catch((e) => onError(message(e))), [onError]);
  useEffect(() => { load(); }, [load]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    onError('');
    try {
      await api(editing ? `/api/companies/${editing}` : '/api/companies', editing ? 'PUT' : 'POST', form);
      setForm(emptyCompany);
      setEditing('');
      await load();
    } catch (err) {
      onError(message(err));
    }
  };
  const toggle = async (c: Company) => {
    onError('');
    try {
      await api(`/api/companies/${c.id}`, 'PUT', { active: !c.active });
      await load();
    } catch (err) {
      onError(message(err));
    }
  };

  const selected = list.find((c) => c.id === editing);
  const pick = (c: Company | null) => {
    setEditing(c?.id || '');
    setForm(c ? { name: c.name, keywords: c.keywords || '', about: c.about || '', tone: c.tone || '' } : emptyCompany);
  };

  return (
    <div className="sys-section">
      <nav className="sys-group-grid" aria-label="Empresas cadastradas">
        {list.map((c) => (
          <button type="button" key={c.id} className={`sys-group-card ${editing === c.id ? 'active' : ''}`} onClick={() => pick(c)}>
            <span className="sys-icon-chip"><Building2 size={17} /></span>
            <span className="sys-group-meta">
              <strong>{c.name}</strong>
              <span className="sys-group-status"><span className={`sys-dot ${c.active ? 'on' : 'off'}`} />{c.active ? 'Ativa' : 'Inativa'}</span>
            </span>
          </button>
        ))}
        <button type="button" className={`sys-group-card ${editing ? '' : 'active'}`} onClick={() => pick(null)}>
          <span className="sys-icon-chip">+</span>
          <span className="sys-group-meta"><strong>Nova empresa</strong></span>
        </button>
      </nav>

      <section className="sys-detail-card">
        <div className="sys-detail-head">
          <span className="sys-brand-tile lg">{(selected?.name || '+').slice(0, 2).toUpperCase()}</span>
          <div className="sys-detail-info">
            <div className="sys-detail-title-row"><h3>{selected ? selected.name : 'Nova empresa'}</h3></div>
            <p>Com duas ou mais empresas ativas, o cliente novo é direcionado pela palavra-chave ou escolhe no menu.</p>
          </div>
          {selected && (
            <div className="sys-detail-actions">
              <button type="button" className="btn" onClick={() => toggle(selected)}>{selected.active ? 'Desativar' : 'Ativar'}</button>
            </div>
          )}
        </div>
        <form className="emp-form" onSubmit={save}>
          <label>Nome<input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>
          <label>Palavras-chave, separadas por vírgula<input className="input" placeholder="casamento, clipe, evento" value={form.keywords} onChange={(e) => setForm({ ...form, keywords: e.target.value })} /></label>
          <label>O que a empresa faz (a IA usa isto)<textarea className="textarea" rows={3} value={form.about} onChange={(e) => setForm({ ...form, about: e.target.value })} /></label>
          <label>Tom de voz<input className="input" value={form.tone} onChange={(e) => setForm({ ...form, tone: e.target.value })} /></label>
          <div className="emp-actions"><button type="submit" className="btn btn-acao">{selected ? 'Salvar alterações' : 'Criar empresa'}</button></div>
        </form>
      </section>
    </div>
  );
};

const TeamView: React.FC<{ onError: (m: string) => void }> = ({ onError }) => {
  const [users, setUsers] = useState<Member[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [form, setForm] = useState({ name: '', email: '', password: '', companyIds: [] as string[] });
  const load = useCallback(async () => {
    try {
      setCompanies((await api<{ companies: Company[] }>('/api/companies')).companies);
      setUsers((await api<{ users: Member[] }>('/api/users')).users);
    } catch (err) {
      onError(message(err));
    }
  }, [onError]);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    onError('');
    try {
      await fn();
      await load();
    } catch (err) {
      onError(message(err));
    }
  };
  const flip = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);

  return (
    <div className="sys-section">
      <p>A equipe vê somente o atendimento das empresas marcadas. Funil, financeiro, catálogo e configurações ficam só com o dono.</p>
      {users.filter((u) => u.role !== 'admin').map((u) => (
        <div key={u.id} className="emp-row">
          <span className="sys-icon-chip"><UserRound size={16} /></span>
          <div className="emp-grow">
            <strong>{u.name}</strong>
            <small>{u.email}</small>
          </div>
          <div className="emp-checks">
            {companies.map((c) => (
              <label key={c.id}>
                <input type="checkbox" checked={u.companyIds.includes(c.id)} onChange={() => act(() => api(`/api/users/${u.id}`, 'PUT', { companyIds: flip(u.companyIds, c.id) }))} /> {c.name}
              </label>
            ))}
          </div>
          <button type="button" className="btn" onClick={() => window.confirm(`Remover o acesso de ${u.name}?`) && act(() => api(`/api/users/${u.id}`, 'DELETE'))}>Remover</button>
        </div>
      ))}
      <form
        className="sys-detail-card emp-form"
        onSubmit={(e) => {
          e.preventDefault();
          act(async () => {
            await api('/api/users', 'POST', form);
            setForm({ name: '', email: '', password: '', companyIds: [] });
          });
        }}
      >
        <h3>Novo usuário da equipe</h3>
        <input className="input" placeholder="Nome" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
        <input className="input" type="email" placeholder="E-mail" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
        <input className="input" type="password" autoComplete="new-password" placeholder="Senha (mín. 8, letra e número)" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
        <div className="emp-checks">
          {companies.map((c) => (
            <label key={c.id}>
              <input type="checkbox" checked={form.companyIds.includes(c.id)} onChange={() => setForm({ ...form, companyIds: flip(form.companyIds, c.id) })} /> {c.name}
            </label>
          ))}
        </div>
        <div className="emp-actions">
          <button type="submit" className="btn btn-acao">Criar usuário</button>
        </div>
      </form>
    </div>
  );
};

const BackupView: React.FC<{ onError: (m: string) => void }> = ({ onError }) => {
  const [data, setData] = useState<{ backups: Backup[]; folder: string }>({ backups: [], folder: '' });
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<{ backups: Backup[]; folder: string }>('/api/backups').then(setData).catch((e) => onError(message(e))), [onError]);
  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    onError('');
    try {
      setNotice(await fn());
      await load();
    } catch (err) {
      onError(message(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sys-section">
      <p>Um backup é feito por dia e os 7 mais recentes ficam guardados neste mesmo computador. Copie a pasta para outro disco de vez em quando. A sessão do WhatsApp não entra: após restaurar, pode ser preciso ler o QR de novo.</p>
      <small className="mono">{data.folder}</small>
      {notice && <div role="status"><strong>{notice}</strong></div>}
      <div className="emp-actions">
        <button type="button" className="btn btn-acao" disabled={busy} onClick={() => run(async () => { await api('/api/backups', 'POST', {}); return 'Backup criado.'; })}>Fazer backup agora</button>
      </div>
      {data.backups.map((b) => (
        <div key={b.name} className="emp-row">
          <div>
            <strong>{new Date(b.createdAt).toLocaleString('pt-BR')}</strong>
            <small>Banco: {(b.dbBytes / 1024 / 1024).toFixed(1)} MB</small>
          </div>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => window.confirm('Restaurar este backup? O que foi feito depois dele sai do sistema (uma cópia do estado atual é guardada).') && run(async () => (await api<{ message: string }>(`/api/backups/${b.name}/restore`, 'POST', {})).message)}
          >
            Restaurar
          </button>
        </div>
      ))}
    </div>
  );
};

export const CompanyHub: React.FC<{ user: AuthUser; onLogout?: () => void }> = ({ user, onLogout }) => {
  const isOwner = user.role === 'admin';
  const [tab, setTab] = useState<'inbox' | 'companies' | 'team' | 'backup'>('inbox');
  const [error, setError] = useState('');

  return (
    <div className={`miolo sys-hub emp-hub ${onLogout ? 'is-standalone' : ''}`}>
      <div className="toolbar-linha sys-toolbar">
        {onLogout ? (
          <div className="emp-brand"><ZapFlowLogo size={26} /><strong>ZapFlow · Atendimento</strong></div>
        ) : (
          <div className="segmentado" role="tablist" aria-label="Seções de empresas">
            {([['inbox', 'Atendimento'], ['companies', 'Empresas'], ['team', 'Equipe'], ['backup', 'Backup']] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => { setError(''); setTab(id); }}>{label}</button>
            ))}
          </div>
        )}
        {onLogout && (
          <div className="sys-top-actions">
            <button type="button" className="btn" onClick={onLogout}><LogOut size={14} /> Sair</button>
          </div>
        )}
      </div>
      {error && <div className="auth-error" role="alert">{error}</div>}
      {tab === 'inbox' && <InboxView onError={setError} />}
      {tab === 'companies' && <CompaniesView onError={setError} />}
      {tab === 'team' && <TeamView onError={setError} />}
      {tab === 'backup' && <BackupView onError={setError} />}
    </div>
  );
};
