import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  Bookmark,
  Brain,
  Check,
  ChevronDown,
  Compass,
  Cpu,
  ExternalLink,
  Loader2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { LeadOpsMap, type OpsAction, type OpsEntities, type OpsMatch } from './LeadOpsMap';
import { ZapFlowLogo } from './ZapFlowLogo';
import { ConsultMindMap } from './ConsultMindMap';
import { copyToClipboard } from '../lib/clipboard';

type Source = { name?: string; toolId?: string; ms?: number; note?: string };

type InvestStep = {
  phase?: string;
  label?: string;
  tool?: string;
  ok?: boolean;
  ms?: number;
  error?: string;
};

type Investigation = {
  steps?: InvestStep[];
  toolsUsed?: string[];
  rounds?: number;
  ms?: number;
  goals?: string[];
  budget?: { calls?: number; max?: number };
};

type EvidenceLayers = {
  found?: string[];
  calculated?: string[];
  inferred?: string[];
  hypotheses?: string[];
  missing?: string[];
};

type Recommendation = {
  problem?: string;
  evidence?: string[];
  impact?: string;
  priority?: string;
  action?: string;
  limitations?: string;
  confidence?: number;
  pendingAction?: {
    needsConfirmation?: boolean;
    action?: string;
    payload?: Record<string, unknown>;
    message?: string;
  } | null;
};

type AiEngineInfo = {
  mode?: 'local' | 'llm';
  provider?: string | null;
  providerName?: string | null;
  model?: string | null;
  usedLlm?: boolean;
  fallbackReason?: string | null;
  costBrl?: number | null;
};

type ChatTurn = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  title?: string;
  ok?: boolean;
  sources?: Source[];
  intent?: string;
  matches?: OpsMatch[];
  actions?: OpsAction[];
  entities?: OpsEntities;
  data?: any;
  board?: boolean;
  insight?: string;
  followUps?: string[];
  canSave?: boolean;
  confidence?: number;
  agents?: { id: string; label: string }[];
  investigation?: Investigation;
  evidenceLayers?: EvidenceLayers;
  toolsUsed?: string[];
  recommendations?: Recommendation[];
  aiEngine?: AiEngineInfo;
};

type MentionContact = { id: string; name: string; phone?: string; stage?: string };

type KnowledgeDraft = {
  name?: string;
  blurb?: string;
  site?: string;
  tags?: string[];
  payload?: Record<string, unknown>;
};

type FocusOps = {
  entities: OpsEntities;
  matches: OpsMatch[];
  actions: OpsAction[];
  sources: Source[];
  data?: any;
  title?: string;
  turnId?: string;
  insight?: string;
  followUps?: string[];
  knowledgeDraft?: KnowledgeDraft;
  canSaveKnowledge?: boolean;
};

type ChatListItem = {
  id: string;
  title: string;
  preview: string;
  saved: boolean;
  archived?: boolean;
  updatedAt: string;
};

type LearningEvidence = {
  type?: string;
  id?: string;
  contactId?: string;
  contactName?: string;
  contactStage?: string;
  excerpt?: string;
  at?: string;
};

type LearningItem = {
  id: string;
  kind?: string;
  title: string;
  body: string;
  subject?: string;
  confidence: number;
  origin?: string;
  originLabel?: string;
  active?: boolean;
  createdAt?: string;
  updatedAt?: string;
  evidences?: LearningEvidence[];
};

type AutoLearnStatus = {
  config: {
    enabled: boolean;
    minOccurrences: number;
    minConfidence: number;
    lastRunAt: string | null;
    lastSummary: { scannedMessages: number; created: number; note: string } | null;
  };
  stats: { total: number; active: number; paused: number };
  rules: string[];
  items: LearningItem[];
};

type AiProviderOption = {
  id: string;
  name: string;
  summary: string;
  configured: boolean;
  isDefault: boolean;
  savedModel: string;
  models: string[];
  keyHint: string;
};

type ConsultAiStatus = {
  mode: 'local' | 'llm';
  provider: string | null;
  providerName: string | null;
  model: string | null;
  configuredCount: number;
  lastTest?: {
    ok: boolean;
    provider?: string;
    model?: string;
    latencyMs?: number;
    error?: string | null;
    checkedAt?: string;
  } | null;
  providers: AiProviderOption[];
};

type UserProfileProp = {
  name?: string;
  avatar?: string;
};

const LEARN_KEY = 'zapflow_consult_learn_v1';

type LearnStore = {
  prompts: Record<string, number>;
  lastFocusName?: string;
};

function loadLearn(): LearnStore {
  try {
    const raw = localStorage.getItem(LEARN_KEY);
    if (!raw) return { prompts: {} };
    const j = JSON.parse(raw);
    return { prompts: j.prompts || {}, lastFocusName: j.lastFocusName };
  } catch {
    return { prompts: {} };
  }
}

function saveLearn(next: LearnStore) {
  try {
    localStorage.setItem(LEARN_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

function rememberPrompt(q: string, focusName?: string) {
  const cur = loadLearn();
  const key = q.trim().slice(0, 120);
  if (key.length < 2) return;
  cur.prompts[key] = (cur.prompts[key] || 0) + 1;
  if (focusName) cur.lastFocusName = focusName;
  const ranked = Object.entries(cur.prompts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40);
  cur.prompts = Object.fromEntries(ranked);
  saveLearn(cur);
}

function isFreshBoardIntent(intent?: string, entities?: OpsEntities) {
  const i = String(intent || '');
  if (
    /^(ops_context|ops_command|chat_react|soft_refuse|refuse|help|site_answer|miss|crm_intel|crm_miss|intel_orchestrate|mindmap|learning_save|reasoner)$/.test(
      i
    ) ||
    i === 'open_ficha'
  ) {
    return i === 'open_ficha' && Boolean(entities);
  }
  if (
    entities?.kind === 'company' ||
    entities?.kind === 'domain' ||
    entities?.kind === 'process' ||
    entities?.kind === 'brand' ||
    entities?.kind === 'product'
  ) {
    return /dossier_|cnpj|dominio|datajud|process|who_is|domain/.test(i) || !i;
  }
  return /dossier_|cnpj|dominio|datajud|process|who_is/.test(i);
}

// A resposta mistura dados do CRM (nome de perfil e mensagens de clientes do WhatsApp):
// escapa o HTML antes de aplicar o markdown, senão um nome como <img onerror=...> vira script.
function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function renderAnswer(text: string) {
  return text.split('\n').map((line, i) => {
    const html = escapeHtml(line)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/_(.+?)_/g, '<em>$1</em>');
    return (
      <p
        key={i}
        className="consult-line"
        style={{ margin: line.trim() ? '0 0 6px' : '0 0 10px', minHeight: line.trim() ? undefined : 6 }}
        dangerouslySetInnerHTML={{ __html: html || '&nbsp;' }}
      />
    );
  });
}

function greetingLine() {
  const h = new Date().getHours();
  if (h < 12) return 'Bom dia';
  if (h < 18) return 'Boa tarde';
  return 'Boa noite';
}

function cleanTitle(s: string) {
  return String(s || '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function userInitials(name?: string) {
  const parts = String(name || 'Você').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'VC';
  return (parts[0][0] + (parts[1]?.[0] || parts[0][1] || '')).toUpperCase();
}

function formatDatePt(iso?: string | null) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function ConsultChat({
  initialPrompt = '',
  onConsumedPrompt,
  userProfile,
  onOpenConnections,
  onNavigateTab,
}: {
  initialPrompt?: string;
  onConsumedPrompt?: () => void;
  userProfile?: UserProfileProp;
  onOpenConnections?: (group?: string) => void;
  onNavigateTab?: (tab: string) => void;
} = {}) {
  const [input, setInput] = useState('');
  const consumedPromptRef = useRef('');
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionResults, setMentionResults] = useState<MentionContact[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [selectedContact, setSelectedContact] = useState<MentionContact | null>(null);
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [focus, setFocus] = useState<FocusOps | null>(null);
  const [flash, setFlash] = useState('');
  const [chatId, setChatId] = useState<string | null>(null);
  const [chatSaved, setChatSaved] = useState(false);

  // Sidebar de conversas (compacta, recolhível, recentes + arquivadas + menu 3 pontos)
  const [historyCollapsed, setHistoryCollapsed] = useState(false);
  const [historyView, setHistoryView] = useState<'active' | 'archived'>('active');
  const [history, setHistory] = useState<ChatListItem[]>([]);
  const [chatCounts, setChatCounts] = useState<{ active: number; archived: number }>({ active: 0, archived: 0 });
  const [openMenuChatId, setOpenMenuChatId] = useState<string | null>(null);
  const [confirmDeleteChat, setConfirmDeleteChat] = useState<ChatListItem | null>(null);

  // Autoaprender & Memória (drawer limpo)
  const [autoLearnStatus, setAutoLearnStatus] = useState<AutoLearnStatus | null>(null);
  const [showLearnDrawer, setShowLearnDrawer] = useState(false);
  const [learnFilter, setLearnFilter] = useState<'active' | 'paused' | 'all'>('active');
  const [learnBusy, setLearnBusy] = useState(false);
  const [confirmDeleteLearnId, setConfirmDeleteLearnId] = useState<string | null>(null);
  const [learningDraft, setLearningDraft] = useState<{ turn: ChatTurn; text: string } | null>(null);

  // Motor de IA BYOK direto na Consulta
  const [aiStatus, setAiStatus] = useState<ConsultAiStatus | null>(null);
  const [showAiMenu, setShowAiMenu] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiFeedback, setAiFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Mapa ao vivo
  const [showMindMap, setShowMindMap] = useState(false);

  const [pendingAction, setPendingAction] = useState<{
    action: string;
    payload?: Record<string, unknown>;
    message?: string;
  } | null>(null);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const chatIdRef = useRef<string | null>(null);
  const focusRef = useRef<FocusOps | null>(null);

  useEffect(() => {
    chatIdRef.current = chatId;
  }, [chatId]);
  useEffect(() => {
    focusRef.current = focus;
  }, [focus]);

  const showNotice = useCallback((msg: string) => {
    setFlash(msg);
    window.setTimeout(() => setFlash((cur) => (cur === msg ? '' : cur)), 2000);
  }, []);

  const refreshHistory = useCallback(async (view: 'active' | 'archived' = historyView) => {
    try {
      const r = await fetch(`/api/consult/chats?archived=${view === 'archived' ? '1' : '0'}&limit=25`);
      const out = await r.json();
      if (out.ok) {
        setHistory(out.items || []);
        if (out.counts) setChatCounts(out.counts);
      }
    } catch {
      /* ignore */
    }
  }, [historyView]);

  const refreshAutoLearn = useCallback(async () => {
    try {
      const r = await fetch('/api/consult/intel/auto-learn/status');
      const out = await r.json();
      if (out.ok) setAutoLearnStatus(out);
    } catch {
      /* ignore */
    }
  }, []);

  const refreshAiStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/consult/ai/status');
      const out = await r.json();
      if (out.ok) setAiStatus(out);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    refreshHistory(historyView);
  }, [historyView, refreshHistory]);

  useEffect(() => {
    refreshAutoLearn();
    refreshAiStatus();
  }, [refreshAutoLearn, refreshAiStatus]);

  useEffect(() => {
    const closePopovers = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.zf-chat-menu-wrap')) setOpenMenuChatId(null);
      if (!target.closest('.zf-ai-selector-wrap')) setShowAiMenu(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenuChatId(null);
        setShowAiMenu(false);
        setShowLearnDrawer(false);
        setConfirmDeleteChat(null);
      }
    };
    window.addEventListener('mousedown', closePopovers);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', closePopovers);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [turns, busy, focus?.turnId]);

  useEffect(() => {
    if (mentionQuery === null) {
      setMentionResults([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const r = await fetch(`/api/consult/contacts?q=${encodeURIComponent(mentionQuery)}`, {
          signal: controller.signal,
        });
        const out = await r.json();
        if (out.ok) setMentionResults(out.items || []);
      } catch {
        /* busca cancelada */
      }
    }, 120);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [mentionQuery]);

  const chooseMention = (contact: MentionContact) => {
    const el = inputRef.current;
    const cursor = el?.selectionStart ?? input.length;
    const before = input.slice(0, cursor).replace(/@[\p{L}\p{N} ._-]*$/u, `@${contact.name} `);
    setInput(before + input.slice(cursor));
    setSelectedContact(contact);
    setMentionQuery(null);
    setMentionResults([]);
    el?.focus();
  };

  const persistChat = useCallback(
    async (nextTurns: ChatTurn[], nextFocus: FocusOps | null, opts?: { saved?: boolean }) => {
      if (!nextTurns.length) return;
      try {
        const r = await fetch('/api/consult/chats', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: chatIdRef.current || undefined,
            turns: nextTurns,
            focus: nextFocus,
            saved: opts?.saved,
          }),
        });
        const out = await r.json();
        if (out.ok && out.id) {
          setChatId(out.id);
          chatIdRef.current = out.id;
          if (typeof out.saved === 'boolean') setChatSaved(out.saved);
          refreshHistory(historyView);
        }
      } catch {
        /* ignore */
      }
    },
    [refreshHistory, historyView]
  );

  const startNew = () => {
    setLearningDraft(null);
    setPendingAction(null);
    setTurns([]);
    setFocus(null);
    setChatId(null);
    chatIdRef.current = null;
    setChatSaved(false);
    setInput('');
    setSelectedContact(null);
    setMentionQuery(null);
    inputRef.current?.focus();
  };

  const loadChat = async (id: string) => {
    setLearningDraft(null);
    setSelectedContact(null);
    setMentionQuery(null);
    setInput('');
    setPendingAction(null);
    setOpenMenuChatId(null);
    setBusy(true);
    try {
      const r = await fetch(`/api/consult/chats/${id}`);
      const out = await r.json();
      if (!out.ok || !out.chat) return;
      setChatId(out.chat.id);
      chatIdRef.current = out.chat.id;
      setChatSaved(Boolean(out.chat.saved));
      setTurns(Array.isArray(out.chat.turns) ? out.chat.turns : []);
      setFocus(out.chat.focus || null);
    } catch {
      /* ignore */
    } finally {
      setBusy(false);
    }
  };

  const archiveOrRestoreChat = async (item: ChatListItem, archive: boolean) => {
    setOpenMenuChatId(null);
    try {
      const r = await fetch(`/api/consult/chats/${item.id}/${archive ? 'archive' : 'unarchive'}`, {
        method: 'POST',
      });
      const out = await r.json();
      if (out.ok) {
        if (archive && chatIdRef.current === item.id && historyView === 'active') {
          startNew();
        }
        await refreshHistory(historyView);
        showNotice(archive ? 'Conversa arquivada' : 'Conversa restaurada');
      }
    } catch {
      showNotice('Falha ao atualizar conversa');
    }
  };

  const confirmDeleteChatAction = async () => {
    if (!confirmDeleteChat) return;
    const target = confirmDeleteChat;
    setConfirmDeleteChat(null);
    try {
      const r = await fetch(`/api/consult/chats/${target.id}`, { method: 'DELETE' });
      const out = await r.json();
      if (out.ok) {
        if (chatIdRef.current === target.id) startNew();
        await refreshHistory(historyView);
        showNotice('Conversa apagada');
      }
    } catch {
      showNotice('Falha ao apagar conversa');
    }
  };

  const pinHistory = async () => {
    if (!chatIdRef.current) {
      await persistChat(turns, focus, { saved: true });
      showNotice('Histórico salvo');
      return;
    }
    try {
      const r = await fetch(`/api/consult/chats/${chatIdRef.current}/save`, { method: 'POST' });
      const out = await r.json();
      if (out.ok) {
        setChatSaved(true);
        showNotice('Histórico salvo');
        refreshHistory(historyView);
      }
    } catch {
      /* ignore */
    }
  };

  const selectAiMode = async (mode: 'local' | 'llm', provider?: string, model?: string) => {
    setAiFeedback(null);
    try {
      const r = await fetch('/api/consult/ai/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, provider, model }),
      });
      const out = await r.json();
      if (!out.ok) {
        setAiFeedback({ ok: false, text: out.error || 'Não foi possível selecionar o provedor.' });
        return;
      }
      if (out.status) setAiStatus(out.status);
      else await refreshAiStatus();
      setAiFeedback({
        ok: true,
        text: mode === 'local' ? 'Modo local ativado.' : `Conectado: ${out.status?.providerName || provider} (${out.status?.model || model}).`,
      });
    } catch {
      setAiFeedback({ ok: false, text: 'Falha ao salvar seleção de IA.' });
    }
  };

  const testAiNow = async (provider?: string | null, model?: string | null) => {
    setAiTesting(true);
    setAiFeedback(null);
    try {
      const r = await fetch('/api/consult/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: provider || undefined, model: model || undefined }),
      });
      const out = await r.json();
      setAiFeedback({
        ok: Boolean(out.ok),
        text: out.ok ? out.message || 'Conexão validada.' : out.error || 'Falha no teste de conexão.',
      });
      await refreshAiStatus();
    } catch {
      setAiFeedback({ ok: false, text: 'Erro de rede ao testar a conexão de IA.' });
    } finally {
      setAiTesting(false);
    }
  };

  const toggleAutoLearnEnabled = async () => {
    if (!autoLearnStatus) return;
    setLearnBusy(true);
    try {
      const nextEnabled = !autoLearnStatus.config.enabled;
      const r = await fetch('/api/consult/intel/auto-learn/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      const out = await r.json();
      if (out.ok) {
        setAutoLearnStatus(out);
        showNotice(nextEnabled ? 'Autoaprender ativado' : 'Autoaprender pausado');
      }
    } finally {
      setLearnBusy(false);
    }
  };

  const runAutoLearnNow = async () => {
    setLearnBusy(true);
    try {
      const r = await fetch('/api/consult/intel/auto-learn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: false }),
      });
      const out = await r.json();
      await refreshAutoLearn();
      showNotice(out.ok ? out.summary?.note || 'Análise de padrões concluída' : out.error || 'Autoaprender desativado');
    } finally {
      setLearnBusy(false);
    }
  };

  const toggleLearningItemActive = async (item: LearningItem) => {
    setLearnBusy(true);
    try {
      await fetch(`/api/consult/learnings/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !item.active }),
      });
      await refreshAutoLearn();
    } finally {
      setLearnBusy(false);
    }
  };

  const deleteLearningItem = async (id: string) => {
    setLearnBusy(true);
    setConfirmDeleteLearnId(null);
    try {
      await fetch(`/api/consult/learnings/${id}`, { method: 'DELETE' });
      await refreshAutoLearn();
      showNotice('Aprendizado removido');
    } finally {
      setLearnBusy(false);
    }
  };

  const runAction = async (action: OpsAction) => {
    if (action.kind === 'copy' && action.value) {
      showNotice((await copyToClipboard(action.value)) ? 'Copiado' : 'Falha ao copiar');
      if (action.wa) window.open(action.wa, '_blank', 'noopener');
      return;
    }
    if (action.kind === 'nav') {
      if (onNavigateTab && action.href) {
        onNavigateTab(action.href.replace(/^#/, ''));
      } else {
        window.location.hash = action.href || '#clientes';
      }
      return;
    }
    if (action.kind !== 'crm') return;
    setBusy(true);
    try {
      const r = await fetch('/api/consult/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: action.id, payload: action.payload, confirmed: true }),
      });
      const out = await r.json();
      const nextTurns: ChatTurn[] = [
        ...turns,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: [out.message || out.error || 'Ação concluída.', out.draft || out.note].filter(Boolean).join('\n\n'),
          title: out.ok ? 'CRM' : 'Falha',
          ok: Boolean(out.ok),
        },
      ];
      setTurns(nextTurns);
      let nextFocus = focus;
      if (out.ok && focus && out.contact) {
        const nextMatches = [
          {
            id: out.contact.id,
            name: out.contact.name,
            phone: out.contact.phone,
            stage: out.contact.stage,
            reason: 'atualizado agora',
          },
          ...focus.matches.filter((m) => m.id !== out.contact.id),
        ];
        nextFocus = { ...focus, matches: nextMatches };
        setFocus(nextFocus);
      }
      persistChat(nextTurns, nextFocus);
    } catch (err: any) {
      setTurns((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: err?.message || 'Falha ao aplicar no CRM.',
          ok: false,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const ask = async (question: string) => {
    const shownQuestion = question.trim();
    const mention = selectedContact && shownQuestion.includes(`@${selectedContact.name}`) ? selectedContact : null;
    const q = mention ? shownQuestion.replace(`@${mention.name}`, mention.name) : shownQuestion;
    if (!q || busy) return;
    setInput('');
    setMentionQuery(null);
    setSelectedContact(null);
    setPendingAction(null);
    rememberPrompt(q, focus?.entities.fantasy || focus?.entities.name);
    const userTurn: ChatTurn = { id: `u_${Date.now()}`, role: 'user', text: shownQuestion };
    const withUser = [...turns, userTurn];
    setTurns(withUser);
    setBusy(true);
    try {
      const r = await fetch('/api/consult', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: q,
          context:
            focus || mention
              ? {
                  entities: mention ? { kind: 'contact', name: mention.name, contactId: mention.id } : focus?.entities,
                  data: {
                    ...(focus?.data || {}),
                    investigationFocus:
                      (mention
                        ? { contactId: mention.id, contactIds: [mention.id], focusName: mention.name }
                        : focus?.data?.investigationFocus) ||
                      (focus?.entities?.contactId
                        ? {
                            contactId: focus.entities.contactId,
                            focusName: focus.entities.fantasy || focus.entities.name,
                            contactIds: focus.matches?.map((m) => m.id).filter(Boolean) || [],
                          }
                        : undefined),
                  },
                  matches: mention
                    ? [{ id: mention.id, name: mention.name, phone: mention.phone, stage: mention.stage, reason: 'selecionado com @' }]
                    : focus?.matches,
                  actions: focus?.actions,
                  knowledgeDraft: focus?.knowledgeDraft,
                  mentionedContact: mention || undefined,
                  investigationFocus:
                    (mention
                      ? { contactId: mention.id, contactIds: [mention.id], focusName: mention.name }
                      : focus?.data?.investigationFocus) ||
                    (focus?.entities?.contactId
                      ? {
                          contactId: focus.entities.contactId,
                          focusName: focus.entities.fantasy || focus.entities.name,
                          contactIds: focus.matches?.map((m) => m.id).filter(Boolean) || [],
                        }
                      : undefined),
                }
              : undefined,
        }),
      });
      const out = await r.json();
      const board =
        Boolean(out.entities) &&
        out.ok !== false &&
        isFreshBoardIntent(out.intent, out.entities) &&
        (out.intent === 'open_ficha' ||
          !focus ||
          out.intent === 'who_is' ||
          /dossier_|cnpj|dominio|datajud|process/.test(String(out.intent || '')));

      if (out.copyValue) {
        if (await copyToClipboard(String(out.copyValue))) showNotice('Copiado');
        if (out.wa) window.open(out.wa, '_blank', 'noopener');
      }

      let nextFocus = mention
        ? ({
            entities: { kind: 'contact', name: mention.name, contactId: mention.id },
            matches: [{ id: mention.id, name: mention.name, phone: mention.phone, stage: mention.stage, reason: 'selecionado com @' }],
            actions: [],
            sources: [],
            data: { investigationFocus: { contactId: mention.id, contactIds: [mention.id], focusName: mention.name } },
          } as FocusOps)
        : focus;
      if (!mention && out.investigationFocus && !out.investigationFocus.contactId && !out.investigationFocus.agentIds?.length) {
        nextFocus = null;
      }
      let assistantTurn: ChatTurn;

      if (out.intent === 'ops_command' && out.contact && focus) {
        const nextMatches = [
          {
            id: out.contact.id,
            name: out.contact.name,
            phone: out.contact.phone,
            stage: out.contact.stage,
            reason: 'atualizado agora',
          },
          ...focus.matches.filter((m) => m.id !== out.contact.id),
        ];
        nextFocus = { ...focus, matches: nextMatches };
      }

      if (
        !board &&
        /^(ops_context|ops_command|chat_react|soft_refuse|refuse|help|site_answer|miss|crm_intel|crm_miss|intel_orchestrate|mindmap|learning_save|reasoner)$/.test(
          String(out.intent || '')
        )
      ) {
        if (out.investigationFocus?.agentIds?.length) {
          nextFocus = {
            entities: { name: 'Agentes' },
            matches: [],
            actions: [],
            sources: out.sources || [],
            data: { investigationFocus: out.investigationFocus },
          };
        } else if (nextFocus) {
          nextFocus = {
            ...nextFocus,
            matches: out.matches?.length ? out.matches : nextFocus.matches,
            followUps: out.followUps?.length ? out.followUps : nextFocus.followUps,
            actions: out.actions?.length ? out.actions : nextFocus.actions,
            data: {
              ...(nextFocus.data || {}),
              ...(out.data || {}),
              investigationFocus:
                out.investigationFocus ||
                out.data?.investigationFocus ||
                nextFocus.data?.investigationFocus,
            },
            entities: out.entities?.contactId ? out.entities : nextFocus.entities,
          };
        } else if (out.entities?.contactId || out.investigationFocus?.contactId) {
          nextFocus = {
            entities: out.entities || {
              kind: 'contact',
              name: out.investigationFocus.focusName,
              contactId: out.investigationFocus.contactId,
            },
            matches: out.matches || [],
            actions: out.actions || [],
            sources: out.sources || [],
            data: {
              ...(out.data || {}),
              investigationFocus: out.investigationFocus || out.data?.investigationFocus,
            },
            title: out.title,
            followUps: out.followUps || [],
          };
        }
        assistantTurn = {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: out.answer || 'Sem detalhes extras.',
          ok: Boolean(out.ok),
          title: out.title || 'Sobre a operação',
          sources: out.sources || [],
          intent: out.intent,
          confidence: typeof out.confidence === 'number' ? out.confidence : undefined,
          agents: Array.isArray(out.agents)
            ? out.agents.map((a: any) => ({ id: a.id, label: a.label }))
            : undefined,
          data: {
            sourceRefs: out.data?.sourceRefs,
            question: q,
            window: out.investigationFocus?.window,
            contactId: out.entities?.contactId,
          },
          investigation: out.investigation,
          evidenceLayers: out.evidenceLayers,
          toolsUsed: out.toolsUsed || out.investigation?.toolsUsed,
          recommendations: out.recommendations || out.data?.recommendations || [],
          followUps: out.followUps || out.suggestions || [],
          aiEngine: out.aiEngine,
        };
      } else if (board) {
        const turnId = `a_${Date.now()}`;
        nextFocus = {
          entities: out.entities,
          matches: out.matches || [],
          actions: out.actions || [],
          sources: out.sources || [],
          data: out.data,
          title: out.title,
          turnId,
          insight: out.insight || '',
          followUps: out.followUps || out.suggestions || [],
          knowledgeDraft: out.knowledgeDraft,
          canSaveKnowledge: Boolean(out.canSaveKnowledge),
        };
        assistantTurn = {
          id: turnId,
          role: 'assistant',
          text: out.answer && String(out.intent) === 'open_ficha' ? out.answer : '',
          ok: true,
          title: out.title,
          entities: out.entities,
          matches: out.matches || [],
          actions: out.actions || [],
          data: out.data,
          sources: out.sources || [],
          board: true,
          insight: out.insight || '',
          followUps: out.followUps || out.suggestions || [],
          canSave: Boolean(out.canSaveKnowledge),
          aiEngine: out.aiEngine,
        };
      } else {
        if (out.entities && out.canSaveKnowledge) {
          nextFocus = {
            entities: out.entities,
            matches: out.matches || [],
            actions: out.actions || [],
            sources: out.sources || [],
            data: out.data,
            title: out.title,
            insight: out.insight || '',
            followUps: out.followUps || out.suggestions || [],
            knowledgeDraft: out.knowledgeDraft,
            canSaveKnowledge: true,
          };
        }
        assistantTurn = {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: out.answer || out.error || 'Sem resposta.',
          title: out.title,
          ok: Boolean(out.ok),
          sources: out.sources || [],
          intent: out.intent,
          canSave: Boolean(out.canSaveKnowledge),
          confidence: typeof out.confidence === 'number' ? out.confidence : undefined,
          agents: Array.isArray(out.agents)
            ? out.agents.map((a: any) => ({ id: a.id, label: a.label }))
            : undefined,
          data: out.data,
          investigation: out.investigation,
          evidenceLayers: out.evidenceLayers,
          toolsUsed: out.toolsUsed || out.investigation?.toolsUsed,
          recommendations: out.recommendations || out.data?.recommendations || [],
          followUps: out.followUps || out.suggestions || [],
          aiEngine: out.aiEngine,
        };
      }

      const nextTurns = [...withUser, assistantTurn];
      setTurns(nextTurns);
      setFocus(nextFocus);
      await persistChat(nextTurns, nextFocus);
      if (out.intent === 'learning_save') refreshAutoLearn();
      const confirm = out.pendingAction || out.data?.needsConfirmation || out.data?.pendingAction || null;
      if (confirm?.action) {
        setPendingAction({
          action: confirm.action,
          payload: confirm.payload,
          message: confirm.message,
        });
      }
      if (out.intent === 'mindmap' || /mapa mental/i.test(q)) setShowMindMap(true);
    } catch (err: any) {
      const nextTurns = [
        ...withUser,
        {
          id: `a_${Date.now()}`,
          role: 'assistant' as const,
          text: err?.message || 'Falha de rede na consulta.',
          ok: false,
        },
      ];
      setTurns(nextTurns);
      persistChat(nextTurns, focusRef.current);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  useEffect(() => {
    const p = String(initialPrompt || '').trim();
    if (!p || p === consumedPromptRef.current) return;
    consumedPromptRef.current = p;
    setInput(p);
    onConsumedPrompt?.();
    window.setTimeout(() => {
      ask(p);
    }, 60);
  }, [initialPrompt]);

  const saveObservation = async (turn: ChatTurn, observation: string) => {
    const body = observation.trim();
    if (!body) return;
    setBusy(true);
    try {
      const data = turn.data || {};
      const res = await fetch('/api/consult/learnings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'observation',
          origin: 'consulta-manual',
          title: body.split('\n')[0].slice(0, 80),
          body,
          contactId: data.contactId,
          sourceRefs: data.sourceRefs || [],
          context: { turnId: turn.id, window: data.window, tools: turn.toolsUsed },
        }),
      });
      if (!res.ok) throw new Error();
      await refreshAutoLearn();
      setLearningDraft(null);
      showNotice('Aprendizado salvo');
    } catch {
      showNotice('Falha ao salvar a observação');
    } finally {
      setBusy(false);
    }
  };

  const empty = turns.length === 0;

  const autoGrow = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };

  const configuredProviders = (aiStatus?.providers || []).filter((p) => p.configured);
  const currentProviderObj = configuredProviders.find((p) => p.id === aiStatus?.provider) || null;
  const aiButtonLabel =
    aiStatus?.mode === 'llm' && aiStatus.providerName
      ? `${aiStatus.providerName.split(' ')[0]} · ${aiStatus.model || 'padrão'}`
      : 'Modo local';

  const autoLearnItems = (autoLearnStatus?.items || []).filter((item) => {
    if (learnFilter === 'active') return item.active !== false;
    if (learnFilter === 'paused') return item.active === false;
    return true;
  });

  const composer = (
    <form
      className="zf-composer"
      onSubmit={(e) => {
        e.preventDefault();
        ask(input);
      }}
    >
      <div className="zf-input-wrap">
        {mentionQuery !== null && (
          <div className="zf-mention-list" role="listbox" aria-label="Clientes do CRM">
            {mentionResults.length ? (
              mentionResults.map((contact, index) => (
                <button
                  key={contact.id}
                  type="button"
                  role="option"
                  aria-selected={index === mentionIndex}
                  className={`zf-mention-item ${index === mentionIndex ? 'active' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => chooseMention(contact)}
                >
                  <span>{contact.name}</span>
                  <small>
                    {contact.stage || 'Cliente'} · {contact.phone || 'sem telefone'}
                  </small>
                </button>
              ))
            ) : (
              <div className="zf-mention-empty">Nenhum cliente encontrado</div>
            )}
          </div>
        )}
        <textarea
          ref={inputRef}
          className="zf-composer-input"
          rows={1}
          placeholder={
            focus?.data?.investigationFocus?.agentIds?.length
              ? 'Pergunte sobre os atendimentos desse período…'
              : focus
                ? `Sobre ${focus.entities.fantasy || focus.entities.name} — sócios, lead, esteira…`
                : 'Pergunte sobre o CRM, CNPJ, domínio, processo, CEP ou finanças…'
          }
          value={input}
          disabled={busy}
          onChange={(e) => {
            setInput(e.target.value);
            if (selectedContact && !e.target.value.includes(`@${selectedContact.name}`)) setSelectedContact(null);
            const before = e.target.value.slice(0, e.target.selectionStart);
            const match = before.match(/(?:^|\s)@([\p{L}\p{N} ._-]*)$/u);
            setMentionQuery(match ? match[1].trim() : null);
            setMentionIndex(0);
            autoGrow(e.target);
          }}
          onKeyDown={(e) => {
            if (mentionQuery !== null) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setMentionIndex((i) => Math.min(i + 1, mentionResults.length - 1));
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setMentionIndex((i) => Math.max(i - 1, 0));
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setMentionQuery(null);
                return;
              }
              if (e.key === 'Enter' && mentionResults.length) {
                e.preventDefault();
                chooseMention(mentionResults[mentionIndex] || mentionResults[0]);
                return;
              }
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              ask(input);
            }
          }}
        />
      </div>
      <div className="zf-composer-bar">
        <div className="zf-composer-pills">
          <button type="button" className="zf-pill" disabled={busy} onClick={() => ask('ajuda')}>
            Método
          </button>
          <button type="button" className="zf-pill" disabled={busy || !turns.length} onClick={pinHistory}>
            <Bookmark size={13} /> {chatSaved ? 'Salvo' : 'Salvar histórico'}
          </button>
          {focus?.canSaveKnowledge && (
            <button type="button" className="zf-pill" disabled={busy} onClick={() => ask('Salvar conhecimento')}>
              Salvar ficha
            </button>
          )}
        </div>
        <button className="zf-send" type="submit" disabled={busy || !input.trim()} aria-label="Enviar">
          {busy ? <Loader2 size={18} className="spin" /> : <ArrowUp size={18} />}
        </button>
      </div>
    </form>
  );

  return (
    <div className={`zf-consult ${historyCollapsed ? 'history-collapsed' : ''}`}>
      {!historyCollapsed && (
        <aside className="zf-history" aria-label="Conversas da Consulta">
          <div className="zf-history-top">
            <button type="button" className="zf-history-new" onClick={startNew} disabled={busy}>
              <Plus size={14} /> Nova consulta
            </button>
          </div>

          <div className="zf-history-head-row">
            <div className="zf-history-tabs" role="tablist" aria-label="Filtrar conversas">
              <button
                type="button"
                role="tab"
                aria-selected={historyView === 'active'}
                className={`zf-history-tab ${historyView === 'active' ? 'active' : ''}`}
                onClick={() => setHistoryView('active')}
              >
                Recentes
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={historyView === 'archived'}
                className={`zf-history-tab ${historyView === 'archived' ? 'active' : ''}`}
                onClick={() => setHistoryView('archived')}
              >
                Arquivadas{chatCounts.archived > 0 ? ` (${chatCounts.archived})` : ''}
              </button>
            </div>
          </div>

          <div className="zf-history-list">
            {history.length === 0 && (
              <p className="zf-history-empty">
                {historyView === 'archived' ? 'Nenhuma conversa arquivada.' : 'Nenhuma conversa recente.'}
              </p>
            )}
            {history.map((h) => (
              <div key={h.id} className={`zf-history-row ${chatId === h.id ? 'active' : ''}`}>
                <button
                  type="button"
                  className="zf-history-item"
                  onClick={() => loadChat(h.id)}
                  disabled={busy}
                  title={cleanTitle(h.title)}
                >
                  <span className="zf-history-title">
                    {h.saved ? '★ ' : ''}
                    {cleanTitle(h.title)}
                  </span>
                </button>

                <div className="zf-chat-menu-wrap">
                  <button
                    type="button"
                    className="zf-chat-more"
                    aria-label={`Ações para ${cleanTitle(h.title)}`}
                    aria-expanded={openMenuChatId === h.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpenMenuChatId((cur) => (cur === h.id ? null : h.id));
                    }}
                  >
                    <MoreHorizontal size={14} />
                  </button>
                  {openMenuChatId === h.id && (
                    <div className="zf-chat-popover" role="menu">
                      {h.archived || historyView === 'archived' ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => archiveOrRestoreChat(h, false)}
                        >
                          <ArchiveRestore size={13} /> Desarquivar
                        </button>
                      ) : (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => archiveOrRestoreChat(h, true)}
                        >
                          <Archive size={13} /> Arquivar
                        </button>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        className="danger"
                        onClick={() => {
                          setOpenMenuChatId(null);
                          setConfirmDeleteChat(h);
                        }}
                      >
                        <Trash2 size={13} /> Apagar
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </aside>
      )}

      <div className="zf-main">
        {flash && (
          <div className="zf-flash-bar">
            <span className="consult-flash">{flash}</span>
          </div>
        )}

        <div className="zf-intel-bar">
          <div className="zf-intel-bar-left">
            <button
              type="button"
              className="zf-pill zf-pill-icon"
              title={historyCollapsed ? 'Mostrar conversas recentes' : 'Recolher barra de recentes'}
              aria-label={historyCollapsed ? 'Mostrar conversas recentes' : 'Recolher barra de recentes'}
              onClick={() => setHistoryCollapsed((v) => !v)}
            >
              {historyCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
            </button>

            <div className="zf-ai-selector-wrap">
              <button
                type="button"
                className={`zf-pill zf-ai-trigger ${aiStatus?.mode === 'llm' ? 'connected' : ''}`}
                onClick={() => {
                  setShowAiMenu((v) => !v);
                  setAiFeedback(null);
                  refreshAiStatus();
                }}
                aria-expanded={showAiMenu}
              >
                <span className={`zf-status-dot ${aiStatus?.mode === 'llm' ? 'on' : ''}`} />
                {aiStatus?.mode === 'llm' ? <Sparkles size={13} /> : <Cpu size={13} />}
                <span>{aiButtonLabel}</span>
                <ChevronDown size={13} />
              </button>

              {showAiMenu && (
                <section className="zf-ai-popover" role="dialog" aria-label="Motor de inteligência da Consulta">
                  <div className="zf-ai-pop-head">
                    <div>
                      <strong>Motor da Consulta</strong>
                      <small>
                        {aiStatus?.mode === 'llm'
                          ? 'LLM conectado ao Reasoning Engine com ferramentas do CRM e telemetria.'
                          : 'Reasoning Engine operando localmente sobre CRM e APIs públicas.'}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="zf-mm-icon-btn"
                      aria-label="Fechar seletor de IA"
                      onClick={() => setShowAiMenu(false)}
                    >
                      <X size={14} />
                    </button>
                  </div>

                  <div className="zf-ai-pop-list">
                    <button
                      type="button"
                      className={`zf-ai-opt ${aiStatus?.mode === 'local' ? 'active' : ''}`}
                      onClick={() => selectAiMode('local')}
                    >
                      <div>
                        <strong>Modo local (sem custo de API)</strong>
                        <small>Investiga CRM, Financeiro, Rastreamento, Catálogo e APIs públicas.</small>
                      </div>
                      {aiStatus?.mode === 'local' && <Check size={15} />}
                    </button>

                    {configuredProviders.length > 0 ? (
                      <>
                        <div className="zf-ai-pop-sep">Provedores configurados em Conexões</div>
                        {configuredProviders.map((prov) => {
                          const selected = aiStatus?.mode === 'llm' && aiStatus.provider === prov.id;
                          return (
                            <button
                              key={prov.id}
                              type="button"
                              className={`zf-ai-opt ${selected ? 'active' : ''}`}
                              onClick={() => selectAiMode('llm', prov.id, prov.savedModel)}
                            >
                              <div>
                                <strong>{prov.name}</strong>
                                <small>
                                  Modelo: <span className="mono">{prov.savedModel}</span>
                                  {prov.keyHint ? ` · chave ${prov.keyHint}` : ''}
                                </small>
                              </div>
                              {selected && <Check size={15} />}
                            </button>
                          );
                        })}
                      </>
                    ) : (
                      <div className="zf-ai-empty-box">
                        Nenhum provedor de IA configurado ainda. Cadastre sua chave BYOK em Conexões para combinar LLM com as ferramentas do CRM.
                      </div>
                    )}
                  </div>

                  {aiStatus?.mode === 'llm' && currentProviderObj && (
                    <div className="zf-ai-model-box">
                      <label className="zf-ai-model-label">
                        <span>Modelo em uso</span>
                        <select
                          value={aiStatus.model || currentProviderObj.savedModel}
                          onChange={(e) => selectAiMode('llm', currentProviderObj.id, e.target.value)}
                        >
                          {currentProviderObj.models.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  )}

                  {aiFeedback && (
                    <div className={`zf-ai-feedback ${aiFeedback.ok ? 'ok' : 'bad'}`}>{aiFeedback.text}</div>
                  )}

                  {aiStatus?.lastTest && !aiFeedback && (
                    <div className={`zf-ai-feedback ${aiStatus.lastTest.ok ? 'ok' : 'bad'}`}>
                      {aiStatus.lastTest.ok
                        ? `Último teste OK (${aiStatus.lastTest.model} · ${aiStatus.lastTest.latencyMs}ms)`
                        : aiStatus.lastTest.error || 'Último teste apresentou erro.'}
                    </div>
                  )}

                  <div className="zf-ai-pop-foot">
                    {aiStatus?.mode === 'llm' && aiStatus.provider && (
                      <button
                        type="button"
                        className="btn"
                        disabled={aiTesting}
                        onClick={() => testAiNow(aiStatus.provider, aiStatus.model)}
                      >
                        {aiTesting ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                        {aiTesting ? 'Testando…' : 'Testar conexão'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-acao"
                      onClick={() => {
                        setShowAiMenu(false);
                        onOpenConnections?.('ia');
                      }}
                    >
                      Configurar em Conexões <ExternalLink size={12} />
                    </button>
                  </div>
                </section>
              )}
            </div>
          </div>

          <div className="zf-intel-bar-right">
            <button
              type="button"
              className={`zf-pill ${showMindMap ? 'active' : ''}`}
              disabled={busy}
              onClick={() => setShowMindMap((v) => !v)}
            >
              <Compass size={13} /> {showMindMap ? 'Ocultar mapa' : 'Mapa vivo'}
            </button>
            <button
              type="button"
              className={`zf-pill ${showLearnDrawer ? 'active' : ''}`}
              disabled={busy}
              onClick={() => {
                setShowLearnDrawer(true);
                refreshAutoLearn();
              }}
            >
              <span className={`zf-status-dot ${autoLearnStatus?.config.enabled ? 'on' : ''}`} />
              <Brain size={13} />
              Autoaprender · {autoLearnStatus?.config.enabled ? 'Ativo' : 'Pausado'}
              {(autoLearnStatus?.stats.active || 0) > 0 ? ` (${autoLearnStatus?.stats.active})` : ''}
            </button>
          </div>
        </div>

        <ConsultMindMap
          open={showMindMap}
          onClose={() => setShowMindMap(false)}
          onAsk={ask}
          onNavigateTab={onNavigateTab}
        />

        {pendingAction && (
          <div className="zf-pending-action">
            <div>
              Ação sensível pendente: <strong>{pendingAction.action}</strong>
              {pendingAction.message ? ` — ${pendingAction.message}` : ''}
            </div>
            <div className="zf-pending-action-actions">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={async () => {
                  await runAction({
                    kind: 'crm',
                    id: pendingAction.action,
                    label: pendingAction.action,
                    payload: pendingAction.payload,
                  } as OpsAction);
                  setPendingAction(null);
                }}
              >
                Confirmar
              </button>
              <button type="button" className="ops3-ghost" onClick={() => setPendingAction(null)}>
                Cancelar
              </button>
            </div>
          </div>
        )}

        <div className="zf-scroll" ref={scrollerRef}>
          {empty ? (
            <div className="zf-hero">
              <ZapFlowLogo size={88} hero title="ZapFlow Consulta" />
              <p className="zf-hello">{greetingLine()}</p>
              <h2>
                Como o ZapFlow pode <em>consultar</em> agora?
              </h2>
              <p className="zf-hero-sub">
                Pergunta aberta — a Consulta interpreta, cruza CRM, financeiro, catálogo e APIs públicas e responde com evidência.
              </p>
              <div className="zf-hero-composer">{composer}</div>
            </div>
          ) : (
            <div className="zf-thread">
              {turns.map((t) => (
                <div key={t.id} className={`gpt-row ${t.role}`}>
                  <div className="gpt-avatar" aria-hidden>
                    {t.role === 'user' ? (
                      userProfile?.avatar ? (
                        <img
                          src={userProfile.avatar}
                          alt={userProfile.name || 'Você'}
                          width={30}
                          height={30}
                          className="gpt-avatar-img"
                        />
                      ) : (
                        userInitials(userProfile?.name)
                      )
                    ) : (
                      'ZF'
                    )}
                  </div>
                  <div className="gpt-bubble">
                    {t.role === 'user' ? (
                      <p className="gpt-user">{t.text}</p>
                    ) : t.board && t.entities ? (
                      <>
                        <LeadOpsMap
                          entities={focus?.turnId === t.id ? focus.entities : t.entities}
                          matches={focus?.turnId === t.id ? focus.matches : t.matches}
                          actions={focus?.turnId === t.id ? focus.actions : t.actions}
                          data={focus?.turnId === t.id ? focus.data : t.data}
                          sources={t.sources}
                          insight={focus?.turnId === t.id ? focus.insight : t.insight}
                          followUps={focus?.turnId === t.id ? focus.followUps : t.followUps}
                          busy={busy}
                          onAction={runAction}
                          onAsk={ask}
                        />
                        {flash && focus?.turnId === t.id && <div className="consult-flash">{flash}</div>}
                      </>
                    ) : (
                      <>
                        {t.title && (
                          <div className={`consult-meta ${t.ok === false ? 'bad' : ''}`}>{t.title}</div>
                        )}
                        {(t.confidence != null ||
                          (t.agents && t.agents.length > 0) ||
                          t.investigation?.rounds ||
                          t.aiEngine?.usedLlm ||
                          t.aiEngine?.fallbackReason) && (
                          <div className="zf-intel-meta">
                            {t.aiEngine?.usedLlm && (
                              <span>
                                {t.aiEngine.providerName} · {t.aiEngine.model}
                              </span>
                            )}
                            {t.aiEngine?.fallbackReason && (
                              <span title={t.aiEngine.fallbackReason}>Fallback local</span>
                            )}
                            {t.confidence != null && <span>confiança {Math.round(t.confidence * 100)}%</span>}
                            {t.investigation?.rounds != null && <span>{t.investigation.rounds} rodada(s)</span>}
                            {t.agents?.map((a) => (
                              <span key={a.id}>{a.label}</span>
                            ))}
                          </div>
                        )}
                        {t.investigation?.steps && t.investigation.steps.length > 0 && (
                          <details className="zf-invest-trace">
                            <summary>
                              Investigação · {(t.toolsUsed || t.investigation.toolsUsed || []).length || t.investigation.steps.length} passos
                            </summary>
                            <ol>
                              {t.investigation.steps.slice(0, 24).map((s, i) => (
                                <li key={i} className={s.ok === false ? 'bad' : s.ok ? 'ok' : ''}>
                                  <span className="zf-invest-phase">{s.phase || 'step'}</span>
                                  {s.label || s.tool || '—'}
                                  {s.ms != null ? ` · ${s.ms}ms` : ''}
                                </li>
                              ))}
                            </ol>
                            {Array.isArray(t.toolsUsed) && t.toolsUsed.length > 0 && (
                              <div className="zf-intel-sources">
                                {t.toolsUsed.slice(0, 10).map((tool, i) => (
                                  <span key={`${tool}-${i}`}>{tool}</span>
                                ))}
                              </div>
                            )}
                          </details>
                        )}
                        {t.evidenceLayers &&
                          (t.evidenceLayers.found?.length ||
                            t.evidenceLayers.missing?.length ||
                            t.evidenceLayers.calculated?.length) && (
                            <details className="zf-invest-trace">
                              <summary>Evidências e limites</summary>
                              <div className="zf-evidence-layers">
                                {t.evidenceLayers.found?.slice(0, 4).map((x, i) => (
                                  <span key={`f${i}`} className="found">
                                    {x}
                                  </span>
                                ))}
                                {t.evidenceLayers.calculated?.slice(0, 3).map((x, i) => (
                                  <span key={`c${i}`} className="calc">
                                    {x}
                                  </span>
                                ))}
                                {t.evidenceLayers.missing?.slice(0, 3).map((x, i) => (
                                  <span key={`m${i}`} className="miss">
                                    {x}
                                  </span>
                                ))}
                              </div>
                            </details>
                          )}
                        {renderAnswer(
                          t.intent === 'reasoner' && t.evidenceLayers
                            ? t.text.split('— Evidência —')[0].split('Recomendações (copiloto')[0].trim() ||
                                'Veja as evidências da consulta.'
                            : t.text
                        )}
                        {Array.isArray(t.recommendations) && t.recommendations.length > 0 && (
                          <div className="zf-recs">
                            <div className="zf-recs-title">Recomendações · confirmação humana</div>
                            {t.recommendations.slice(0, 6).map((rec, i) => (
                              <details key={i} className="zf-rec">
                                <summary>
                                  <span className={`zf-rec-pri ${rec.priority || 'media'}`}>
                                    {(rec.priority || 'media').toUpperCase()}
                                  </span>
                                  {rec.problem || 'Recomendação'}
                                </summary>
                                <p className="zf-rec-action">{rec.action}</p>
                                {rec.evidence?.length ? (
                                  <ul className="zf-rec-ev">
                                    {rec.evidence.slice(0, 3).map((e, j) => (
                                      <li key={j}>{e}</li>
                                    ))}
                                  </ul>
                                ) : null}
                                {rec.limitations ? <p className="zf-rec-lim">{rec.limitations}</p> : null}
                                {rec.pendingAction?.action ? (
                                  <button
                                    type="button"
                                    className="btn"
                                    disabled={busy}
                                    onClick={() =>
                                      runAction({
                                        id: rec.pendingAction!.action!,
                                        label: rec.pendingAction!.action!,
                                        kind: 'crm',
                                        payload: rec.pendingAction!.payload,
                                      } as OpsAction)
                                    }
                                  >
                                    Aprovar ação
                                  </button>
                                ) : null}
                              </details>
                            ))}
                          </div>
                        )}
                        {Array.isArray(t.followUps) && t.followUps.length > 0 && (
                          <div className="zf-followups">
                            {t.followUps.slice(0, 4).map((f) => (
                              <button
                                key={f}
                                type="button"
                                className="ops3-ghost"
                                disabled={busy}
                                onClick={() => ask(f)}
                              >
                                {f}
                              </button>
                            ))}
                          </div>
                        )}
                        {Array.isArray(t.sources) && t.sources.length > 0 && (
                          <div className="zf-intel-sources">
                            {t.sources.slice(0, 6).map((s, i) => (
                              <span key={`${s.name}-${i}`}>
                                {s.name}
                                {s.note ? ` · ${s.note}` : ''}
                              </span>
                            ))}
                          </div>
                        )}
                        {t.canSave && (
                          <button
                            type="button"
                            className="ops3-ghost"
                            style={{ marginTop: 8 }}
                            disabled={busy}
                            onClick={() => ask('Salvar conhecimento')}
                          >
                            Salvar ficha
                          </button>
                        )}
                        {(t.intent === 'crm_intel' ||
                          t.intent === 'intel_orchestrate' ||
                          t.intent === 'reasoner') && (
                          <button
                            type="button"
                            className="ops3-ghost"
                            style={{ marginTop: 8, marginLeft: 8 }}
                            disabled={busy}
                            onClick={() => setLearningDraft({ turn: t, text: '' })}
                          >
                            Salvar aprendizado
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
              {busy && (
                <div className="gpt-row assistant">
                  <div className="gpt-avatar">ZF</div>
                  <div className="gpt-bubble gpt-thinking">
                    <Loader2 size={16} className="spin" /> Consultando…
                  </div>
                </div>
              )}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        {!empty && (
          <div className="zf-composer-dock">
            {focus && (
              <div className="zf-toolbar">
                <span className="gpt-focus-pill">{focus.entities.fantasy || focus.entities.name}</span>
              </div>
            )}
            {composer}
          </div>
        )}

        {/* Modal de confirmação de exclusão de conversa */}
        {confirmDeleteChat && (
          <div
            className="zf-learning-backdrop"
            role="presentation"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setConfirmDeleteChat(null);
            }}
          >
            <section className="zf-learning-dialog" role="dialog" aria-modal="true" aria-labelledby="zf-del-chat-title">
              <h3 id="zf-del-chat-title">Apagar conversa?</h3>
              <p>
                A conversa <strong>“{cleanTitle(confirmDeleteChat.title)}”</strong> será removida permanentemente do histórico. Se quiser apenas tirá-la dos recentes, use Arquivar.
              </p>
              <div className="zf-learning-actions">
                <button type="button" className="ops3-ghost" onClick={() => setConfirmDeleteChat(null)}>
                  Cancelar
                </button>
                <button type="button" className="btn btn-perigo" onClick={confirmDeleteChatAction}>
                  Apagar conversa
                </button>
              </div>
            </section>
          </div>
        )}

        {/* Modal de observação manual */}
        {learningDraft && (
          <div
            className="zf-learning-backdrop"
            role="presentation"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setLearningDraft(null);
            }}
          >
            <form
              className="zf-learning-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="zf-learning-title"
              onSubmit={(e) => {
                e.preventDefault();
                saveObservation(learningDraft.turn, learningDraft.text);
              }}
            >
              <h3 id="zf-learning-title">O que a Consulta deve lembrar?</h3>
              <p>Escreva o aprendizado em suas palavras. A conversa inteira não será transformada em memória.</p>
              <textarea
                autoFocus
                value={learningDraft.text}
                onChange={(e) => setLearningDraft({ ...learningDraft, text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setLearningDraft(null);
                }}
                placeholder="Ex.: Este cliente prefere retorno por mensagem após a proposta."
                rows={4}
                maxLength={1200}
              />
              <div className="zf-learning-actions">
                <button type="button" className="ops3-ghost" onClick={() => setLearningDraft(null)}>
                  Cancelar
                </button>
                <button type="submit" className="btn btn-acao" disabled={busy || !learningDraft.text.trim()}>
                  Salvar aprendizado
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Drawer de Autoaprender & Memória */}
        {showLearnDrawer && (
          <div
            className="proposal-drawer-backdrop"
            role="presentation"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setShowLearnDrawer(false);
            }}
          >
            <aside className="proposal-drawer zf-learn-drawer" role="dialog" aria-modal="true" aria-label="Autoaprender e memória">
              <div className="proposal-drawer-head">
                <div>
                  <h3>Autoaprender e memória</h3>
                  <p>
                    {autoLearnStatus?.config.enabled
                      ? 'Ativo · registra apenas padrões recorrentes com evidência.'
                      : 'Pausado · novos padrões automáticos não serão gravados.'}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-quieto"
                  aria-label="Fechar painel de Autoaprender"
                  onClick={() => setShowLearnDrawer(false)}
                >
                  <X size={16} />
                </button>
              </div>

              <div className="zf-learn-drawer-body">
                <section className="zf-learn-status-card">
                  <div className="zf-learn-status-row">
                    <div>
                      <strong>Status do Autoaprender</strong>
                      <small>
                        {autoLearnStatus?.config.lastRunAt
                          ? `Última análise: ${formatDatePt(autoLearnStatus.config.lastRunAt)}`
                          : 'Nenhuma varredura automática executada ainda.'}
                      </small>
                    </div>
                    <button
                      type="button"
                      className={`btn ${autoLearnStatus?.config.enabled ? 'btn-acao' : ''}`}
                      disabled={learnBusy}
                      onClick={toggleAutoLearnEnabled}
                    >
                      {autoLearnStatus?.config.enabled ? (
                        <>
                          <Pause size={13} /> Ativado (pausar)
                        </>
                      ) : (
                        <>
                          <Play size={13} /> Ativar
                        </>
                      )}
                    </button>
                  </div>

                  {autoLearnStatus?.config.lastSummary?.note && (
                    <p className="zf-learn-last-note">{autoLearnStatus.config.lastSummary.note}</p>
                  )}

                  <ul className="zf-learn-rules">
                    {(autoLearnStatus?.rules || []).map((rule, i) => (
                      <li key={i}>{rule}</li>
                    ))}
                  </ul>

                  <div className="zf-learn-status-actions">
                    <button
                      type="button"
                      className="btn"
                      disabled={learnBusy || !autoLearnStatus?.config.enabled}
                      onClick={runAutoLearnNow}
                    >
                      {learnBusy ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                      Analisar evidências agora
                    </button>
                  </div>
                </section>

                <div className="zf-learn-filter-bar" role="tablist" aria-label="Filtrar aprendizados">
                  <button
                    type="button"
                    className={`zf-mm-chip ${learnFilter === 'active' ? 'active' : ''}`}
                    onClick={() => setLearnFilter('active')}
                  >
                    Ativos ({autoLearnStatus?.stats.active || 0})
                  </button>
                  <button
                    type="button"
                    className={`zf-mm-chip ${learnFilter === 'paused' ? 'active' : ''}`}
                    onClick={() => setLearnFilter('paused')}
                  >
                    Pausados ({autoLearnStatus?.stats.paused || 0})
                  </button>
                  <button
                    type="button"
                    className={`zf-mm-chip ${learnFilter === 'all' ? 'active' : ''}`}
                    onClick={() => setLearnFilter('all')}
                  >
                    Todos ({autoLearnStatus?.stats.total || 0})
                  </button>
                </div>

                {autoLearnItems.length === 0 ? (
                  <div className="zf-learn-empty">
                    Nenhum aprendizado neste filtro. Padrões só são salvos quando há recorrência comprovada no CRM ou quando você registra uma observação manualmente.
                  </div>
                ) : (
                  <ul className="zf-learn-list">
                    {autoLearnItems.map((item) => (
                      <li key={item.id} className={`zf-learn-item ${item.active === false ? 'paused' : ''}`}>
                        <div className="zf-learn-item-head">
                          <strong>{cleanTitle(item.title)}</strong>
                          <span className="selo">{Math.round((item.confidence || 0) * 100)}%</span>
                        </div>
                        <div className="zf-learn-item-meta">
                          <span>{item.originLabel || item.origin || 'Consulta'}</span>
                          <span>·</span>
                          <span>{formatDatePt(item.updatedAt || item.createdAt)}</span>
                        </div>
                        {item.body && <p className="zf-learn-item-body">{cleanTitle(item.body).slice(0, 260)}</p>}

                        {item.evidences && item.evidences.length > 0 && (
                          <details className="zf-learn-ev-box">
                            <summary>Evidências ({item.evidences.length})</summary>
                            <ul>
                              {item.evidences.map((ev, idx) => (
                                <li key={`${ev.id || idx}`}>
                                  <strong>{ev.contactName || ev.type || 'Registro'}</strong>
                                  {ev.contactStage ? ` (${ev.contactStage})` : ''}
                                  {ev.excerpt ? `: “${ev.excerpt}”` : ev.id ? ` · ${ev.id}` : ''}
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}

                        <div className="zf-learn-item-actions">
                          <button
                            type="button"
                            className="ops3-ghost"
                            disabled={learnBusy}
                            onClick={() => {
                              setShowLearnDrawer(false);
                              ask(cleanTitle(item.title));
                            }}
                          >
                            Consultar
                          </button>
                          <button
                            type="button"
                            className="ops3-ghost"
                            disabled={learnBusy}
                            onClick={() => toggleLearningItemActive(item)}
                          >
                            {item.active === false ? 'Reativar' : 'Pausar'}
                          </button>
                          {confirmDeleteLearnId === item.id ? (
                            <button
                              type="button"
                              className="btn btn-perigo"
                              disabled={learnBusy}
                              onClick={() => deleteLearningItem(item.id)}
                            >
                              Confirmar exclusão
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="ops3-ghost"
                              disabled={learnBusy}
                              onClick={() => setConfirmDeleteLearnId(item.id)}
                            >
                              Apagar
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}
