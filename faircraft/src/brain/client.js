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
   * @returns {{ok:true, text:string, attempts:number} | {ok:false, code:string, reason:string, attempts:number}}
   */
  async complete({ messages = [], system = null, kind = 'chat' } = {}) {
    if (this.#breakerOpen()) {
      const wait = Math.ceil((this.breakerCoolMs - (this.now() - this.openedAt)) / 1000);
      this. #notify('brain', `LLM недоступен, пробую через ${wait} с (${this.lastError})`);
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
        return { ok: true, text, attempts: attempt };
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
