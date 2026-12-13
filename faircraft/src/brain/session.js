/**
 * Session — история, переживающая рестарт (порт поведения minecraft-agent-harness:
 * «sessions that survive restarts. Kill an agent, start it again under the same name,
 * and it carries on»). Храним JSONL + компактный ресюми-блок.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_MAX_TURNS = 24;

export class Session {
  constructor({ dir = '.faircraft/sessions', name = 'andy', fs = { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, statSync }, maxTurns = DEFAULT_MAX_TURNS } = {}) {
    this.dir = dir; this.name = name; this.fs = fs; this.maxTurns = maxTurns;
    this.file = join(dir, `${name}.jsonl`);
    this.stateFile = join(dir, `${name}.state.json`);
    if (!this.fs.existsSync(dir)) this.fs.mkdirSync(dir, { recursive: true });
    this.turns = this.#load();
    this.state = this.#loadState();
  }

  #load() {
    if (!this.fs.existsSync(this.file)) return [];
    return this.fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  }

  #loadState() {
    if (!this.fs.existsSync(this.stateFile)) return { goal: null, counters: {}, resumedAt: null };
    try { return JSON.parse(this.fs.readFileSync(this.stateFile, 'utf8')); } catch { return { goal: null, counters: {} }; }
  }

  push(role, content, meta = {}) {
    const turn = { at: new Date().toISOString(), role, content: String(content), ...meta };
    this.turns.push(turn);
    this.fs.appendFileSync(this.file, JSON.stringify(turn) + '\n');
    return turn;
  }

  saveState(patch) {
    this.state = { ...this.state, ...patch, savedAt: new Date().toISOString() };
    this.fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2));
    return this.state;
  }

  /** окно истории для промпта: последние maxTurns, без system */
  window({ maxTurns = this.maxTurns } = {}) {
    return this.turns.filter((t) => t.role !== 'system').slice(-maxTurns)
      .map(({ role, content }) => ({ role, content }));
  }

  /** что сказать модели после рестарта (формулировка из harness, пересказанная) */
  resumeNote() {
    if (!this.state.goal) return null;
    return `Ты переподключился к серверу. Тело, инвентарь и песочница там же, где ты их оставил. ` +
      `Активная цель: ${this.state.goal}. Счётчики: ${JSON.stringify(this.state.counters ?? {})}. Проверь наблюдение и продолжай.`;
  }

  count() { return this.turns.length; }
}
