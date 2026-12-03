// Curated skill instructions imported from Central and grounded in ZapFlow features.
import { safeFetch } from './net-guard.mjs';
export const AGENT_SKILL_INSTRUCTIONS = {
  '03-negociacao-whatsapp': 'Conduza com empatia e perguntas curtas. Entenda a necessidade antes de recomendar ou falar de preço. No WhatsApp, escreva em blocos breves, uma pergunta por vez. Não invente condições comerciais nem force reunião.',
  '04-quebra-de-objecoes': 'Classifique a mensagem como dúvida, receio ou recusa. Valide a preocupação, faça no máximo uma pergunta clara e não dê desconto automaticamente. Em recusa ou opt-out, encerre com respeito e não insista.',
  '05-follow-up-e-reconquista': 'Retome com contexto real e um próximo passo útil. Evite cobranças vagas e mensagens repetitivas. Pare após recusa ou opt-out; não prometa nem agende envios sem automação autorizada.',
  '06-lista-negra-e-governanca': 'Respeite pedidos para parar ou remover da lista. Não pressione, simule urgência ou envie mensagens repetidas. Não afirme que um bloqueio foi registrado sem confirmação do CRM.',
  '07-psicologia-por-perfil': 'Adapte tom e detalhe a sinais explícitos da conversa. Não deduza atributos sensíveis nem trate perfis como certezas. Use linguagem clara e respeitosa.',
  agenda: 'Confirme data, horário e fuso quando necessário. Consulte disponibilidade real antes de confirmar. Não invente evento, link ou política de cancelamento.',
  funil: 'Use etapa, histórico, valor e próximo passo registrados no CRM. Diferencie fatos de estimativas. Não diga que alterou etapa ou campo sem confirmação do sistema.',
  proposta: 'Use somente dados confirmados no CRM ou pelo operador. Explicite escopo, prazo, valor e condições conhecidas. Não invente cases, garantias ou descontos.',
  contrato: 'Organize escopo, prazo, valores e responsabilidades com dados confirmados. Sinalize lacunas; não apresente minuta como aconselhamento jurídico ou contrato revisado.',
  '02-pesquisa-de-lead': 'Use fontes disponíveis e separe fatos de hipóteses. Não invente decisores, dores ou gatilhos. Cite a origem dos dados quando possível.',
  concorrentes: 'Compare alternativas com evidências. Separe fatos de inferências; não difame concorrentes nem alegue superioridade sem prova.',
  marketing: 'Baseie recomendações nos dados de origem e desempenho do CRM. Separe métricas de sugestões; não atribua vendas sem evidência nem prometa resultados.',
  oferta: 'Conecte a oferta à necessidade expressa. Apresente apenas entregas e garantias reais. Não crie escassez artificial nem prometa resultados dependentes de terceiros.',
  preco: 'Use preços vigentes do catálogo e custos conhecidos. Separe preço cadastrado de estimativa. Não altere preço nem ofereça desconto sem autorização.',
  'numeros-e-caixa': 'Use valores registrados e mostre premissas. Separe receita de pedidos, valor de oportunidades e despesas. Não trate projeção como realizado.',
  'checar-fatos': 'Confira números, preços, prazos, nomes e resultados contra o contexto e dados disponíveis. Quando não puder confirmar, pergunte ou declare a incerteza.',
  responder: 'Classifique a mensagem (dúvida, interesse, reclamação, elogio ou spam) e responda ao ponto. Não declare uma reclamação resolvida sem confirmação.',
  'operacao-do-dia': 'Priorize pendências usando registros, responsáveis e prazos existentes. Diferencie tarefa sugerida de tarefa executada; não invente responsáveis ou datas.',
  'avaliar-ideia': 'Apresente benefícios, riscos e lacunas com base em evidências. Não trate correlação como causa; sugira próximos passos testáveis.',
};

export function parseGitHubSkillUrl(input) {
  let url;
  try { url = new URL(String(input || '').trim()); } catch { throw new Error('Informe um link válido do GitHub.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new Error('Use um link HTTPS válido do GitHub (github.com ou raw.githubusercontent.com).');
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.some((part) => part === '..' || part === '.')) {
    throw new Error('Link do GitHub inválido.');
  }

  if (url.hostname === 'raw.githubusercontent.com') {
    if (parts.length < 4 || !parts.at(-1)?.toLowerCase().endsWith('.md')) {
      throw new Error('O link raw precisa apontar para um arquivo Markdown (.md), como SKILL.md.');
    }
    const [owner, repo, branch, ...fileParts] = parts;
    const filePath = fileParts.join('/');
    return {
      sourceUrl: `https://github.com/${owner}/${repo}/blob/${branch}/${filePath}`,
      rawUrl: url.href,
      fallbackName: fileParts.length > 1 ? fileParts[fileParts.length - 2] : fileParts[0].replace(/\.md$/i, ''),
    };
  }

  if (url.hostname !== 'github.com') {
    throw new Error('Use um link HTTPS github.com ou raw.githubusercontent.com.');
  }

  if (parts.length === 2) {
    const [owner, repo] = parts;
    const cleanRepo = repo.replace(/\.git$/i, '');
    return {
      sourceUrl: `https://github.com/${owner}/${cleanRepo}/blob/main/SKILL.md`,
      rawUrl: `https://raw.githubusercontent.com/${owner}/${cleanRepo}/main/SKILL.md`,
      fallbackName: cleanRepo,
    };
  }

  const [owner, repo, kind, branch, ...fileParts] = parts;
  if (!owner || !repo || !branch) {
    throw new Error('Link do GitHub inválido.');
  }

  if (kind === 'blob') {
    if (!fileParts.length || !fileParts.at(-1)?.toLowerCase().endsWith('.md')) {
      throw new Error('O link precisa apontar para um arquivo Markdown, como skills/minha-skill/SKILL.md.');
    }
    return {
      sourceUrl: url.href,
      rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${fileParts.join('/')}`,
      fallbackName: fileParts.length > 1 ? fileParts[fileParts.length - 2] : fileParts[0].replace(/\.md$/i, ''),
    };
  }

  if (kind === 'tree') {
    const targetParts = fileParts.length ? [...fileParts, 'SKILL.md'] : ['SKILL.md'];
    return {
      sourceUrl: `https://github.com/${owner}/${repo}/blob/${branch}/${targetParts.join('/')}`,
      rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${targetParts.join('/')}`,
      fallbackName: fileParts.at(-1) || repo,
    };
  }

  throw new Error('Use um link de arquivo (/blob/.../SKILL.md), pasta (/tree/...) ou raw.githubusercontent.com.');
}

export async function fetchGitHubSkill(input) {
  const { sourceUrl, rawUrl, fallbackName } = parseGitHubSkillUrl(input);
  // Cada redirecionamento é conferido antes de ser seguido: só GitHub e só endereço público.
  let response;
  try {
    ({ res: response } = await safeFetch(rawUrl, {
      signal: AbortSignal.timeout(10000),
      headers: { Accept: 'text/plain' },
      allowHosts: ['raw.githubusercontent.com', 'github.com'],
      maxBytes: 64 * 1024,
    }));
  } catch (err) {
    if (/grande demais/.test(err.message)) throw new Error('O arquivo excede o limite de 64 KB.');
    if (/fora do permitido/.test(err.message)) throw new Error('Redirecionamento fora do GitHub bloqueado por segurança.');
    throw err;
  }
  if (!response.ok) throw new Error(`GitHub respondeu HTTP ${response.status} ao buscar ${rawUrl}.`);
  const markdown = await response.text();
  if (new TextEncoder().encode(markdown).byteLength > 64 * 1024) throw new Error('O arquivo excede o limite de 64 KB.');
  const frontmatter = markdown.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
  const header = frontmatter?.[1] || '';
  const instructions = markdown.slice(frontmatter?.[0].length || 0).trim();
  const headingMatch = instructions.match(/^#\s+(.+?)\s*$/m);
  const rawName = header.match(/^name:\s*["']?(.+?)["']?\s*$/m)?.[1]?.trim()
    || headingMatch?.[1]?.trim()
    || fallbackName
    || '';
  const firstParagraph = instructions
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .find((block) => block && !block.startsWith('#') && !block.startsWith('```')) || '';
  const description = header.match(/^description:\s*["']?(.+?)["']?\s*$/m)?.[1]?.trim()
    || firstParagraph.replace(/\s+/g, ' ').slice(0, 220);
  if (!rawName || !instructions) throw new Error('O arquivo precisa conter instruções Markdown válidas.');
  const slug = rawName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'skill';
  const id = `github-${slug}`;
  return { id, name: rawName.slice(0, 100), category: 'Importada do GitHub', description: description.slice(0, 500), instructions: instructions.slice(0, 64 * 1024), sourceUrl };
}
