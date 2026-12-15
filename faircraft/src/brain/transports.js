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
  stream = true,
  stop = ['\n\n\n'],
} = {}) {
  const request = async ({ messages, system }, wantStream) => {
    const body = {
      model,
      temperature,
      max_tokens: maxTokens,
      stop: stop.length ? stop : undefined,
      messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages],
    };
    if (wantStream) body.stream = true;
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
    } finally { clearTimeout(timer); }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new Error(`${res.status} ${res.statusText}${text ? `: ${text.slice(0, 200)}` : ''}`);
      err.status = res.status;
      if (res.status === 429) err.message = `лимит запросов (429)${text ? `: ${text.slice(0, 120)}` : ''}`;
      if (res.status === 401 || res.status === 403) err.message = `ключ не принят (${res.status}) — проверь API key`;
      throw err;
    }
    return res;
  };

  const transport = async ({ messages, system }) => {
    const res = await request({ messages, system }, false);
    const json = await res.json();
    const text = json?.choices?.[0]?.message?.content ?? '';
    if (!text.trim()) throw new Error('модель вернула пустой ответ');
    return { text, usage: json.usage ?? null };
  };

  /**
   * Стриминг (SSE): первые токены приходят через ~200-800 мс вместо полного ожидания.
   * Для агента это значит: речь в чат начинается, пока модель ещё думает.
   */
  if (stream) {
    transport.stream = async function * ({ messages, system }) {
      const res = await request({ messages, system }, true);
      const reader = res.body?.getReader?.();
      if (!reader) { yield (await res.text()); return; }
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let at;
        while ((at = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, at).trim();
          buf = buf.slice(at + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') return;
          try {
            const json = JSON.parse(payload);
            const delta = json?.choices?.[0]?.delta?.content ?? json?.choices?.[0]?.text ?? '';
            if (delta) yield delta;
          } catch { /* keepalive-строки */ }
        }
      }
    };
  }
  return transport;
}

/** мок-транспорт для тестов и замера скорости без сети: отдаёт текст чанками */
export function mockStreamTransport({ words = 60, chunkDelayMs = 0 } = {}) {
  const text = Array.from({ length: words }, (_, i) => (i % 7 === 0 ? `!dig ${i},1,0` : `слово${i}`)).join(' ');
  const chunks = text.split(/(?<=\s)/);
  async function * stream() {
    for (const c of chunks) { if (chunkDelayMs) await new Promise((r) => setTimeout(r, chunkDelayMs)); yield c; }
  }
  const t = async () => ({ text });
  t.stream = stream;
  return t;
}

/** универсальный хелпер: свой fetch/функция → transport контракта Brain */
export function fetchTransport(fn) {
  if (typeof fn !== 'function') throw new Error('fetchTransport ожидает функцию');
  return fn;
}
