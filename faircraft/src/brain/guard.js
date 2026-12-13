/**
 * LogGate — починка «My brain disconnected, try again.» каждую миллисекунду.
 *
 * В Mindcraft строка-заглушка вшита в 18 адаптеров моделей (src/models/*.js):
 * любая ошибка API превращается в ответ бота, и цикл агента печатает её в чат
 * столько раз, сколько успевает обернуться — без backoff и без подавления повторов.
 * Здесь правила вывода отделены от модели:
 *   · одна и та же категория сообщения проходит не чаще, чем раз в minIntervalMs;
 *   · повторы в окне считаются и одним итогом досылаются при закрытии окна;
 *   · в чат вообще не летит текст ошибки — только одна короткая честная строка.
 */

export class LogGate {
  constructor({
    now = () => Date.now(),
    minIntervalMs = 2000,
    windowMs = 5000,
    write = (line) => console.log(line),
    sink = (line) => process.stderr ? process.stderr : console.error(line),
  } = {}) {
    this.now = now;
    this.minIntervalMs = minIntervalMs;
    this.windowMs = windowMs;
    this.write = write;
    this.sink = sink;
    this.state = new Map(); // kind -> { lastAt, windowStart, repeats, lastText, level }
    this.emitted = 0;
    this.suppressed = 0;
  }

  /**
   * @param {string} kind категория, например 'brain-down' | 'chat' | 'gate'
   * @param {string} text сообщение
   * @param {{force?:boolean, level?:string}} opts
   * @returns {boolean} true — если реально выведено
   */
  once(kind, text, { force = false, level = 'log' } = {}) {
    const t = this.now();
    let s = this.state.get(kind);
    if (!s) {
      s = { lastAt: -Infinity, windowStart: t, repeats: 0, lastText: null, level };
      this.state.set(kind, s);
    }
    if (t - s.windowStart >= this.windowMs) {
      if (s.repeats > 0) this.#flush(kind, s, t);
      s.windowStart = t;
      s.repeats = 0;
      s.lastText = null;
    }
    const sameText = s.lastText === text;
    if (!force && (sameText || t - s.lastAt < this.minIntervalMs)) {
      s.repeats++;
      this.suppressed++;
      return false;
    }
    s.lastAt = t;
    s.lastText = text;
    s.level = level;
    this.emitted++;
    this.#out(level, `[${kind}] ${text}`);
    return true;
  }

  /** чат: короткие строки с тем же дедупом (то, что видит игрок) */
  say(text, opts = {}) { return this.once('chat', text, { level: 'chat', ...opts }); }

  #flush(kind, s, t) {
    if (!s.repeats) return;
    this.#out(s.level, `[${kind}] ещё ${s.repeats} повторов подавлено (${Math.round((t - s.windowStart) / 1000)} с)`);
    this.emitted++;
    s.repeats = 0;
  }

  #out(level, line) {
    if (level === 'chat' && this.chatSink) return this.chatSink(line.replace(/^\[chat\] /, ''));
    if (level === 'error') return this.sink(line);
    this.write(line);
  }

  /** подключить канал чата (bot.chat) — всё уходит через дедуп */
  attachChat(fn) { this.chatSink = fn; return this; }

  counts() { return { emitted: this.emitted, suppressed: this.suppressed }; }
}

/**
 * Оборачивает объект клиента так, чтобы одинаковые строки в чат проходили один раз.
 * Используется и как страховка: если старый код вызывает bot.chat напрямую.
 */
export function guardChatClient(client, gate) {
  if (!client || typeof client.chat !== 'function') return client;
  const original = client.chat.bind(client);
  client.chat = (text, ...rest) => {
    if (typeof text === 'string' && /brain disconnected|Context length|rate limit|ETIMEDOUT/i.test(text)) {
      gate.once('brain', 'мозг недоступен, перехожу на простые команды');
      return;
    }
    if (gate.say(String(text))) return original(text, ...rest);
  };
  return client;
}
