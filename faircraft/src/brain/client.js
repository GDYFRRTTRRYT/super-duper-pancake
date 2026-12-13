/**
 * Brain — вызов LLM с backoff и circuit breaker.
 *
 * Ключевое отличие от mindcraft/src/models/*.js: ошибка API НИКОГДА не становится
 * текстом ответа. Она становится состоянием ('offline' | 'breaker_open'), и агент
 * уходит на детерминированный слой (intents.js), а не спамит в чат.
 *
 * transport — инъекция, чтобы всё тестировалось без сети:
 *   async ({ messages, system }) => ({ text })  или throw
 */

import { ResponseCache } from './cache.js';

export const BRAIN_STATE = { ONLINE: 'online', DEGRADED: 'degraded', OFFLINE: 'offline' };

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

export class Brain {
  constructor({
    transport,
    guard = null,
    maxAttempts = 3,
    baseMs = 500,
    capMs = 30000,
    jitter = 0.25,
    breakerThreshold = 3,
    breakerCoolMs = 30000,
    now = () => Date.now(),
    sleep = sleepDefault,
    onStateChange = () => {},
    random = Math.random,
    trimOnContextError = true,
    cache = null,
    cacheTtlMs = 60000,
    concurrency = 4,
    waitTimeoutMs = 60000,
    waitPollMs = 1000,
    waitMaxLoops = 40,
    waitMaxProbes = 6,
  } = {}) {
    if (typeof transport !== 'function') throw new Error('Brain нужен transport(messages)');
    this.transport = transport;
    this.guard = guard;
    this.maxAttempts = Math.max(1, maxAttempts);
    this.baseMs = baseMs;
    this.capMs = capMs;
    this.jitter = jitter;
    this.breakerThreshold = breakerThreshold;
    this.breakerCoolMs = breakerCoolMs;
    this.now = now;
    this.sleep = sleep;
    this.onStateChange = onStateChange;
    this.random = random;
    this.trimOnContextError = trimOnContextError;

    this.state = BRAIN_STATE.ONLINE;
    this.failures = 0;
    this.openedAt = null;
    this.lastError = null;
    this.calls = 0;
    this.retries = 0;
    this.waitedMs = 0;
    this.outages = [];
    this._outageStart = null;
    this.cache = cache === false ? null : (cache ?? new ResponseCache({ ttlMs: cacheTtlMs, now }));
    this.concurrency = concurrency;
    this.waitTimeoutMs = waitTimeoutMs;
    this.waitPollMs = waitPollMs;
    this.waitMaxLoops = waitMaxLoops;
    this.waitMaxProbes = waitMaxProbes;
    this.idleMs = 0;
    this.probes = 0;
    this.metrics = { calls: 0, cached: 0, ms: 0, tokens: 0, firstTokenMs: 0, streams: 0 };
  }

  /** грубая, но честная мера скорости: токены ≈ слова; считаем по фактическому ответу */
  static countTokens(text) { return String(text ?? '').split(/\s+/).filter(Boolean).length; }

  /** параллельные вызовы с ограничением: команда из 4 агентов не ждёт последовательно */
  async parallel(items, fn, limit = this.concurrency) {
    const out = new Array(items.length);
    let i = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx], idx);
      }
    });
    await Promise.all(workers);
    return out;
  }

  /**
   * Стриминг: ответ приходит чанками, агент видит первые токены сразу.
   * Транспорт может сам отдать transport.stream(...) — иначе обычный complete.
   */
  async completeStream({ messages = [], system = null, onDelta = null, onLine = null, kind = 'plan' } = {}) {
    const t0 = this.now();
    this.metrics.calls++;
    if (typeof this.transport.stream !== 'function') {
      const r = await this.complete({ messages, system, kind });
      if (r.ok) {
        this.metrics.ms += this.now() - t0;
        this.metrics.tokens += Brain.countTokens(r.text);
        this.metrics.firstTokenMs = this.now() - t0;
        onDelta?.(r.text);
      }
      return { ...r, firstTokenMs: this.now() - t0, tokensPerSecond: 0 };
    }
    let text = '';
    let first = null;
    let buf = '';
    const flushLines = async (final = false) => {
      if (!onLine) return;
      let at;
      while ((at = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, at);
        buf = buf.slice(at + 1);
        await onLine(line);
      }
      if (final && buf.trim()) { await onLine(buf); buf = ''; }
    };
    try {
      for await (const chunk of this.transport.stream({ messages, system, kind })) {
        if (first == null) first = this.now() - t0;
        text += chunk;
        buf += chunk;
        await onDelta?.(chunk);
        await flushLines();
      }
      await flushLines(true);
    } catch (err) {
      const r = await this.complete({ messages, system, kind });
      return { ...r, fellBackFromStream: true };
    }
    const ms = Math.max(1, this.now() - t0);
    const tokens = Brain.countTokens(text);
    this.metrics.streams++;
    this.metrics.ms += ms;
    this.metrics.tokens += tokens;
    this.metrics.firstTokenMs = first ?? ms;
    if (this.openedAt != null) { this.failures = 0; this.openedAt = null; this.#setState(BRAIN_STATE.ONLINE, 'stream-ok'); }
    return { ok: true, text, tokensPerSecond: +(tokens / (ms / 1000)).toFixed(1), firstTokenMs: first ?? ms, ms };
  }

  supportsStream() { return typeof this.transport?.stream === 'function'; }

  /** сводка скорости для `--fast` и отчётов */
  speed() {
    const ms = Math.max(1, this.metrics.ms);
    return {
      calls: this.metrics.calls,
      cached: this.metrics.cached,
      streams: this.metrics.streams,
      hitRate: this.metrics.calls ? +(this.metrics.cached / this.metrics.calls).toFixed(2) : 0,
      tokensPerSecond: +(this.metrics.tokens / (ms / 1000)).toFixed(1),
      avgCallMs: Math.round(ms / Math.max(1, this.metrics.calls)),
      firstTokenMs: this.metrics.streams ? Math.round(this.metrics.firstTokenMs / this.metrics.streams) : null,
    };
  }

  get online() { return this.state === BRAIN_STATE.ONLINE; }

  #setState(next, reason) {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange(next, reason);
  }

  #breakerOpen() {
    return this.openedAt != null && this.now() - this.openedAt < this.breakerCoolMs;
  }

  #notify(kind, text) {
    if (this.guard) this.guard.once(kind, text, { level: 'log' });
  }

  #backoffMs(attempt) {
    const raw = Math.min(this.capMs, this.baseMs * 2 ** (attempt - 1));
    const noise = raw * this.jitter * this.random();
    return Math.round(raw + noise);
  }

  /**
   * Минимальная проба «ты живой?»: 1 короткое сообщение, без истории и без кэша.
   * Нужна, чтобы молча восстановить связь, а не дёргать полной задачей каждый тик.
   */
  async probe() {
    this.probes++;
    try {
      const res = await this.transport({
        messages: [{ role: 'user', content: 'ok?' }],
        system: 'Ответь одним словом: ok',
        kind: 'probe',
      });
      const text = typeof res === 'string' ? res : res?.text;
      if (!text) throw new Error('пустой ответ на пробу');
      const ms = this._outageStart ? this.now() - this._outageStart : 0;
      if (this.openedAt != null || this.failures) this.outages.push({ start: this._outageStart, ms, failures: this.failures });
      this.failures = 0;
      this.openedAt = null;
      this.lastError = null;
      this._outageStart = null;
      this.#setState(BRAIN_STATE.ONLINE, 'probe-ok');
      this.#notify('brain', `мозг снова доступен (пауза ${Math.round(ms / 1000)} с)`);
      return { ok: true, text, waitedMs: ms };
    } catch (err) {
      this.openedAt = this.now(); // кулдаун заново: пробы не чаще breakerCoolMs
      this.lastError = shorten(err?.message ?? String(err));
      return { ok: false, reason: this.lastError };
    }
  }

  /**
   * «Ничего не делаем и ждём»: блокируемся до восстановления мозга.
   * Защита от бесконечной петли на фейковых часах — waitMaxLoops.
   * @returns {{online:boolean, waitedMs:number, timedOut?:boolean}}
   */
  async waitOnline({ timeoutMs = this.waitTimeoutMs, pollMs = this.waitPollMs, maxProbes = this.waitMaxProbes } = {}) {
    const t0 = this.now();
    if (this.online) return { online: true, waitedMs: 0 };
    let probes = 0;
    let step = pollMs;
    for (let loop = 0; loop < this.waitMaxLoops; loop++) {
      await this.sleep(step);
      this.idleMs += step;
      if (this.#breakerOpen()) {
        if (this.now() - t0 >= timeoutMs) break;
        continue; // в кулдауне не стучимся
      }
      if (probes >= maxProbes) return { online: false, waitedMs: this.now() - t0, reason: 'probe_budget', probes };
      const p = await this.probe();
      probes++;
      if (p.ok) return { online: true, waitedMs: this.now() - t0, probes };
      step = Math.min(15000, Math.round(step * 1.7)); // мёртвый эндпоинт долбить чаще — плохая идея
      if (this.now() - t0 >= timeoutMs) break;
    }
    return { online: this.online, waitedMs: Math.max(0, this.now() - t0), timedOut: !this.online, probes };
  }

  /**
   * @returns {{ok:true, text:string, attempts:number} | {ok:false, code:string, reason:string, attempts:number}}
   */
  async complete({ messages = [], system = null, kind = 'chat', state = null, useCache = true } = {}) {
    const t0 = this.now();
    const cacheKey = (this.cache && useCache) ? ResponseCache.key({ system: system ?? '', messages, stateHash: state == null ? '' : ResponseCache.stateHash(state) }) : null;
    if (cacheKey) {
      const hit = this.cache.get(cacheKey);
      if (hit) { this.metrics.calls++; this.metrics.cached++; return { ...hit, cached: true }; }
    }
    if (this.#breakerOpen()) {
      const wait = Math.ceil((this.breakerCoolMs - (this.now() - this.openedAt)) / 1000);
      this.#notify('brain', `LLM недоступен, пробую через ${wait} с (${this.lastError})`);
      this.#setState(BRAIN_STATE.DEGRADED, 'breaker_open');
      return { ok: false, code: 'breaker_open', reason: this.lastError ?? 'мозг офлайн', attempts: 0 };
    }

    let msgs = messages;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      this.calls++;
      try {
        const res = await this.transport({ messages: msgs, system, kind });
        const text = typeof res === 'string' ? res : res?.text;
        if (!text) throw new Error('пустой ответ модели');
        if (this.openedAt != null) {
          const ms = this._outageStart ? this.now() - this._outageStart : 0;
          this.outages.push({ start: this._outageStart, ms, failures: this.failures });
          this.#notify('brain', `мозг снова доступен (простой ${Math.round(ms / 1000)} с, ошибок: ${this.failures})`);
        }
        this.failures = 0;
        this.openedAt = null;
        this.lastError = null;
        this._outageStart = null;
        this.#setState(BRAIN_STATE.ONLINE, 'ok');
        const out = { ok: true, text, attempts: attempt, ms: this.now() - t0 };
        this.metrics.calls++;
        this.metrics.ms += Math.max(0, this.now() - t0);
        this.metrics.tokens += Brain.countTokens(text);
        if (cacheKey) this.cache.set(cacheKey, out);
        return out;
      } catch (err) {
        const reason = shorten(err?.message ?? String(err));
        this.lastError = reason;
        this.failures++;
        if (this._outageStart == null) this._outageStart = this.now();
        if (!this.#breakerOpen()) this.openedAt = this.now();

        // «контекст слишком длинный» — урезаем историю и пробуем сразу (порт из mindcraft gpt.js)
        if (this.trimOnContextError && /context.{0,12}(length|window)|too many tokens|max_tokens/i.test(reason) && msgs.length > 2) {
          msgs = msgs.slice(1);
          this.#notify('brain', 'контекст длинный — убираю самые старые ходы');
          attempt -= 1; // trimming истории — не ошибка сети, бюджет попыток не тратим
          if (attempt < 0) attempt = 0;
          continue;
        }

        this.#notify('brain', `ошибка LLM (попытка ${attempt}/${this.maxAttempts}): ${reason}`);

        if (this.failures >= this.breakerThreshold) {
          this.openedAt = this.now();
          this.#setState(BRAIN_STATE.DEGRADED, 'breaker_trip');
          return { ok: false, code: 'breaker_open', reason, attempts: attempt };
        }
        if (attempt === this.maxAttempts) {
          this.#setState(BRAIN_STATE.DEGRADED, 'exhausted');
          return { ok: false, code: 'offline', reason, attempts: attempt };
        }
        const wait = this.#backoffMs(attempt);
        this.retries++;
        this.waitedMs += wait;
        await this.sleep(wait);
      }
    }
    return { ok: false, code: 'offline', reason: this.lastError ?? 'исчерпаны попытки', attempts: this.maxAttempts };
  }
}

export function shorten(s, n = 160) {
  const one = String(s).replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}
