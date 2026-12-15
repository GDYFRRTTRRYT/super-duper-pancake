/**
 * Кэш ответов модели + сборка промпта под prompt caching.
 *
 * Скорость агентского цикла ограничивают не столько токены/сек, сколько лишние
 * обращения: тот же вопрос при том же состоянии мира. Отсюда две меры:
 *  · LRU-кэш ответов по hash(system + messages + stateHash) с TTL;
 *  · prompt-cache-friendly порядок: неизменяемое (правила, туториалы, инструменты)
 *    идёт ПЕРВЫМ, меняющееся наблюдение — ПОСЛЕДНИМ, поэтому провайдеры с
 *    prompt caching (OpenAI/Anthropic/Groq) бьют в кэш и на своей стороне.
 */

import { createHash } from 'node:crypto';

export class ResponseCache {
  constructor({ max = 64, ttlMs = 120000, now = () => Date.now() } = {}) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.now = now;
    this.map = new Map();
    this.stats = { hits: 0, misses: 0, sets: 0, evicted: 0 };
  }

  static key({ system = '', messages = [], stateHash = '' }) {
    const h = createHash('sha256');
    h.update(String(system));
    for (const m of messages) h.update(`${m.role}:${String(m.content).slice(0, 4000)}\n`);
    h.update(`|${stateHash}`);
    return h.digest('hex').slice(0, 32);
  }

  get(key) {
    const hit = this.map.get(key);
    if (!hit) { this.stats.misses++; return null; }
    if (this.now() - hit.at > this.ttlMs) { this.map.delete(key); this.stats.misses++; return null; }
    this.map.delete(key); this.map.set(key, hit); // LRU-освежение
    this.stats.hits++;
    return hit.value;
  }

  set(key, value) {
    this.stats.sets++;
    this.map.set(key, { at: this.now(), value });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
      this.stats.evicted++;
    }
    return value;
  }

  /** хэш быстро меняющейся части: инвентарь + позиция + цель. Нужен, чтобы не путать «тот же вопрос» */
  static stateHash(obj) {
    return createHash('sha1').update(JSON.stringify(obj)).digest('hex').slice(0, 12);
  }

  size() { return this.map.size; }
}

/**
 * Разделяет промпт на стабильный и изменчивый блоки — то, что реально даёт ускорение
 * на провайдерах с кэшем префикса.
 */
export function splitPrompt({ stable = [], variable = [] }) {
  return {
    system: stable.filter(Boolean).join('\n\n'),
    messages: variable.filter(Boolean),
  };
}
