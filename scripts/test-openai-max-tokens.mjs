/**
 * Issue #46 — modelos novos da OpenAI (GPT-6 etc.) precisam de max_completion_tokens.
 * Executar isolado em memória:
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-openai-max-tokens.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { callBYOK } = await import('../server/ai.mjs');

async function bodyFor(provider, model) {
  let sent = null;
  const fetchImpl = async (_url, init) => {
    sent = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: 'x',
        model,
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    };
  };
  const res = await callBYOK({
    system: 'teste',
    messages: [{ role: 'user', content: 'oi' }],
    providerOverride: provider,
    modelOverride: model,
    apiKeyOverride: 'sk-test-fake',
    fetchImpl,
  });
  assert.equal(res.ok, true, `${provider}/${model} deveria responder`);
  assert.equal(sent.model, model, `${provider}/${model}: o modelo enviado mudou`);
  return sent;
}

const novos = [
  ['openai', 'gpt-6-luna'],
  ['openai', 'gpt-5-mini'],
  ['openai', 'GPT-5'],
  ['openai', 'o3-mini'],
  ['openai', 'o4-mini'],
  ['openrouter', 'openai/gpt-6-luna'],
];
for (const [p, m] of novos) {
  const b = await bodyFor(p, m);
  assert.ok('max_completion_tokens' in b, `${m}: deveria usar max_completion_tokens`);
  assert.ok(!('max_tokens' in b), `${m}: não deveria mandar max_tokens`);
  assert.ok(!('temperature' in b), `${m}: não deveria mandar temperature`);
}

const antigos = [
  ['openai', 'gpt-4o'],
  ['openai', 'gpt-4o-mini'],
  ['openai', 'gpt-4.1'],
  ['openai', 'gpt-3.5-turbo'],
  ['ollama', 'gpt-oss:20b'],
  ['openrouter', 'openai/gpt-oss-120b'],
  ['deepseek', 'deepseek-chat'],
  ['grok', 'grok-4'],
];
for (const [p, m] of antigos) {
  const b = await bodyFor(p, m);
  assert.ok('max_tokens' in b, `${m}: deveria usar max_tokens`);
  assert.ok('temperature' in b, `${m}: deveria mandar temperature`);
  assert.ok(!('max_completion_tokens' in b), `${m}: não deveria mandar max_completion_tokens`);
}

console.log('  ✓ GPT-5+, GPT-6 e série o usam max_completion_tokens; GPT-3.5/4, gpt-oss e outros provedores seguem com max_tokens');
