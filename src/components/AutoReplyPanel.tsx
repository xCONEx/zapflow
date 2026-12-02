import React, { useEffect, useState } from 'react';
import { Bot, Clock, MessageSquareText, Plus, Send, Sparkles, Trash2, X } from 'lucide-react';

interface Keyword {
  id: string;
  words: string;
  reply: string;
  enabled: boolean;
}

interface AutoReplyConfig {
  enabled: boolean;
  aiFallback: boolean;
  cooldownMin: number;
  humanPauseHours: number;
  aiDebounceSec: number;
  welcome: { enabled: boolean; text: string };
  away: { enabled: boolean; start: string; end: string; days: number[]; text: string };
  followup?: { text: string };
  keywords: Keyword[];
}

const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

/** Painel de respostas automáticas do WhatsApp: palavra-chave, boas-vindas, fora do horário e IA. */
export const AutoReplyPanel: React.FC<{ onClose: () => void; onToast?: (msg: string) => void }> = ({ onClose, onToast }) => {
  const [cfg, setCfg] = useState<AutoReplyConfig | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [teste, setTeste] = useState('');
  const [resultado, setResultado] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/settings/auto-reply')
      .then((r) => r.json())
      .then(setCfg)
      .catch(() => onToast?.('Não deu para carregar as respostas automáticas.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  if (!cfg) {
    return (
      <div className="ar-overlay" onClick={onClose}>
        <aside className="ar-panel" onClick={(e) => e.stopPropagation()}>
          <p style={{ padding: 24, color: 'var(--tinta-3)' }}>Carregando…</p>
        </aside>
      </div>
    );
  }

  const set = (patch: Partial<AutoReplyConfig>) => setCfg({ ...cfg, ...patch });
  const setKw = (id: string, patch: Partial<Keyword>) =>
    set({ keywords: cfg.keywords.map((k) => (k.id === id ? { ...k, ...patch } : k)) });

  async function salvar() {
    setSalvando(true);
    try {
      const r = await fetch('/api/settings/auto-reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cfg),
      });
      const j = await r.json();
      if (j.config) setCfg(j.config);
      onToast?.('Respostas automáticas salvas.');
    } catch {
      onToast?.('Falhou ao salvar.');
    } finally {
      setSalvando(false);
    }
  }

  async function testar() {
    await salvar();
    const r = await fetch('/api/settings/auto-reply/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: teste, name: 'Maria', isNew: true }),
    });
    const j = await r.json();
    setResultado(j.reply ? `[${j.reply.kind}] ${j.reply.text}` : cfg?.aiFallback ? 'Nenhuma regra bateu → a IA responde.' : 'Nenhuma regra bateu → sem resposta.');
  }

  return (
    <div className="ar-overlay" onClick={onClose}>
      <aside className="ar-panel" role="dialog" aria-label="Respostas automáticas" onClick={(e) => e.stopPropagation()}>
        <header className="ar-head">
          <div>
            <span className="ar-kicker">
              <Bot size={13} /> WhatsApp
            </span>
            <h2>Respostas automáticas</h2>
            <p>O cliente manda mensagem e o ZapFlow responde na hora. Use {'{nome}'} para o primeiro nome.</p>
          </div>
          <button className="bento-arrow" type="button" onClick={onClose} aria-label="Fechar">
            <X size={15} />
          </button>
        </header>

        <div className="ar-body">
          <label className="ar-switch-row is-main">
            <span>
              <strong>Ligar respostas automáticas</strong>
              <small>Desligado, nada sai sozinho (nem regra, nem IA).</small>
            </span>
            <input type="checkbox" checked={cfg.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          </label>

          <section className="ar-card">
            <label className="ar-switch-row">
              <span>
                <strong>
                  <MessageSquareText size={14} /> Boas-vindas
                </strong>
                <small>Primeira mensagem de um contato novo.</small>
              </span>
              <input type="checkbox" checked={cfg.welcome.enabled} onChange={(e) => set({ welcome: { ...cfg.welcome, enabled: e.target.checked } })} />
            </label>
            <textarea className="input" rows={3} value={cfg.welcome.text} onChange={(e) => set({ welcome: { ...cfg.welcome, text: e.target.value } })} />
          </section>

          <section className="ar-card">
            <label className="ar-switch-row">
              <span>
                <strong>
                  <Clock size={14} /> Fora do horário
                </strong>
                <small>Avisa quando a mensagem chega fora do expediente (horário de Brasília).</small>
              </span>
              <input type="checkbox" checked={cfg.away.enabled} onChange={(e) => set({ away: { ...cfg.away, enabled: e.target.checked } })} />
            </label>
            <div className="ar-hours">
              <input className="input mono" type="time" value={cfg.away.start} onChange={(e) => set({ away: { ...cfg.away, start: e.target.value } })} />
              <span>às</span>
              <input className="input mono" type="time" value={cfg.away.end} onChange={(e) => set({ away: { ...cfg.away, end: e.target.value } })} />
            </div>
            <div className="ar-days">
              {DIAS.map((d, i) => {
                const on = cfg.away.days.includes(i);
                return (
                  <button
                    key={d}
                    type="button"
                    className={`ar-day ${on ? 'is-on' : ''}`}
                    aria-pressed={on}
                    onClick={() => set({ away: { ...cfg.away, days: on ? cfg.away.days.filter((x) => x !== i) : [...cfg.away.days, i].sort() } })}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
            <textarea className="input" rows={3} value={cfg.away.text} onChange={(e) => set({ away: { ...cfg.away, text: e.target.value } })} />
            <label className="ar-inline">
              Repetir o aviso no máximo a cada
              <input className="input mono" type="number" min={0} value={cfg.cooldownMin} onChange={(e) => set({ cooldownMin: Number(e.target.value) })} />
              min por contato
            </label>
          </section>

          <section className="ar-card">
            <label className="ar-inline">
              Quando um atendente responde, pausar a IA e as respostas automáticas daquele contato por
              <input className="input mono" type="number" min={0} max={720} value={cfg.humanPauseHours ?? 12} onChange={(e) => set({ humanPauseHours: Number(e.target.value) })} />
              horas (0 = não pausar)
            </label>
          </section>

          <section className="ar-card">
            <label className="ar-inline">
              A IA espera o cliente ficar
              <input className="input mono" type="number" min={0} max={60} value={cfg.aiDebounceSec ?? 8} onChange={(e) => set({ aiDebounceSec: Number(e.target.value) })} />
              segundos sem mandar nada e responde tudo de uma vez (0 = responde cada mensagem)
            </label>
          </section>

          <section className="ar-card">
            <div className="ar-switch-row">
              <span>
                <strong>Palavras-chave</strong>
                <small>Se a mensagem tiver uma das palavras (separe por vírgula), responde o texto.</small>
              </span>
              <button
                className="btn"
                type="button"
                onClick={() => set({ keywords: [...cfg.keywords, { id: `kw_${Date.now()}`, words: '', reply: '', enabled: true }] })}
              >
                <Plus size={14} /> Regra
              </button>
            </div>
            {cfg.keywords.length === 0 && <p className="ar-empty">Nenhuma regra ainda.</p>}
            {cfg.keywords.map((k) => (
              <div key={k.id} className="ar-kw">
                <div className="ar-kw-top">
                  <input type="checkbox" checked={k.enabled} onChange={(e) => setKw(k.id, { enabled: e.target.checked })} aria-label="Regra ativa" />
                  <input className="input" placeholder="preço, valor, quanto custa" value={k.words} onChange={(e) => setKw(k.id, { words: e.target.value })} />
                  <button className="bento-arrow" type="button" aria-label="Apagar regra" onClick={() => set({ keywords: cfg.keywords.filter((x) => x.id !== k.id) })}>
                    <Trash2 size={14} />
                  </button>
                </div>
                <textarea className="input" rows={2} placeholder="Resposta" value={k.reply} onChange={(e) => setKw(k.id, { reply: e.target.value })} />
              </div>
            ))}
          </section>

          <section className="ar-card">
            <span className="ar-switch-row" style={{ padding: 0 }}>
              <span>
                <strong>
                  <Send size={14} /> Follow-up
                </strong>
                <small>
                  Texto do botão Follow-up da conversa. Ele vai para o campo de mensagem, você ajusta e envia. Com a chave de IA em Conexões, a IA reescreve a partir deste modelo e do histórico do cliente. Use {'{nome}'} e {'{assunto}'} (o assunto que o cliente trouxe).
                </small>
              </span>
            </span>
            <textarea className="input" rows={3} value={cfg.followup?.text ?? ''} onChange={(e) => set({ followup: { text: e.target.value } })} />
          </section>

          <label className="ar-switch-row ar-card">
            <span>
              <strong>
                <Sparkles size={14} /> IA responde o resto
              </strong>
              <small>Se nenhuma palavra-chave bater, o agente de IA responde (precisa da chave em Conexões).</small>
            </span>
            <input type="checkbox" checked={cfg.aiFallback} onChange={(e) => set({ aiFallback: e.target.checked })} />
          </label>

          <section className="ar-card">
            <strong style={{ fontSize: 13 }}>Testar</strong>
            <div className="ar-kw-top">
              <input className="input" placeholder="Digite como se fosse o cliente…" value={teste} onChange={(e) => setTeste(e.target.value)} />
              <button className="btn" type="button" onClick={testar} disabled={!teste.trim()}>
                Testar
              </button>
            </div>
            {resultado && <p className="ar-result">{resultado}</p>}
          </section>
        </div>

        <footer className="ar-foot">
          <button className="btn" type="button" onClick={onClose}>
            Fechar
          </button>
          <button className="btn btn-acao" type="button" onClick={salvar} disabled={salvando}>
            {salvando ? 'Salvando…' : 'Salvar'}
          </button>
        </footer>
      </aside>
    </div>
  );
};
