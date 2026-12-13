/**
 * Транспорты LLM. Никаких SDK — один fetch к OpenAI-совместимому /chat/completions
 * (работает с OpenAI, OpenRouter, Groq, Ollama, LM Studio, vLLM, llama.cpp-server),
 * плюс отдельный формат для Anthropic. Всё инжектируется в Brain, поэтому тесты
 * ходят в фейковый транспорт, а не в интернет.
 */

export function openaiTransport({
  baseUrl = process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1',
  model = process.env.LLM_MODEL ?? 'gpt-4o-mini',
  apiKey = process.env.OPENAI_API_KEY,
  temperature = 0.4,
  maxTokens = 700,
  fetchImpl = globalThis.fetch,
  timeoutMs = 45000,
} = {}) {
  return async function transport({ messages, system }) {
    const body = {
      model,
      temperature,
      max_tokens: maxTokens,
      messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages],
    };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
    } catch (err) {
      throw new Error(`сеть недоступна (${err.name}: ${err.message})`);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new Error(`${res.status} ${res.statusText}${text ? `: ${text.slice(0, 200)}` : ''}`);
      err.status = res.status;
      if (res.status === 429) err.message = `лимит запросов (429)${text ? `: ${text.slice(0, 120)}` : ''}`;
      if (res.status === 401 || res.status === 403) err.message = `ключ не принят (${res.status}) — проверь API key`;
      throw err;
    }
    const json = await res.json();
    const text = json?.choices?.[0]?.message?.content ?? '';
    if (!text.trim()) throw new Error('модель вернула пустой ответ');
    return { text };
  };
}

/** универсальный хелпер: свой fetch/функция → transport контракта Brain */
export function fetchTransport(fn) {
  if (typeof fn !== 'function') throw new Error('fetchTransport ожидает функцию');
  return fn;
}
