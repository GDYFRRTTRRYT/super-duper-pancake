/**
 * KnowledgeBase — общая память агентов в Markdown (порт схемы augi-craft/knowledge:
 * skills, lessons, episodes + правило «навык не должен содержать ники и координаты»).
 *
 * Зачем: «умный» агент — это не только модель, а модель, которая помнит, чему
 * научилась в прошлом заходе, и передаёт это другим ботам команды.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const SECTIONS = { skills: '## Навыки', lessons: '## Уроки', episodes: '## Эпизоды' };
const LEVELS = ['draft', 'validated'];
const PII = /(@?[A-Za-z0-9_]{3,16}\s+на\s+-?\d+|x\s*=\s*-?\d+|\bx,?y,?z\b|\(\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*\)|-\d+\s+\d+\s+\-?\d+)/i;
const NICK = /\b(steve|alex|x_x|player\d+|[A-Z][a-z]{4,}\d{2,})\b/;

export class KnowledgeBase {
  constructor({ dir = '.faircraft/kb', name = 'common', fs = { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } } = {}) {
    this.dir = dir;
    this.name = name;
    this.fs = fs;
    this.file = join(dir, `${name}.md`);
    this.ensure();
  }

  ensure() {
    if (!this.fs.existsSync(this.dir)) this.fs.mkdirSync(this.dir, { recursive: true });
    if (!this.fs.existsSync(this.file)) {
      this.fs.writeFileSync(this.file, `# База знаний (${this.name})\n\n${SECTIONS.skills}\n\n${SECTIONS.lessons}\n\n${SECTIONS.episodes}\n`);
    }
    return this;
  }

  #read() { return this.fs.readFileSync(this.file, 'utf8'); }

  #sectionList(section) {
    const src = this.#read();
    const head = SECTIONS[section];
    const i = src.indexOf(head);
    if (i < 0) return [];
    const rest = src.slice(i + head.length);
    const next = rest.indexOf('\n## ');
    const body = next >= 0 ? rest.slice(0, next) : rest;
    return body.split(/\n(?=- )/).filter((l) => l.trim().startsWith('- ')).map(parseEntry).filter(Boolean);
  }

  #append(section, line) {
    const src = this.#read();
    const head = SECTIONS[section];
    const i = src.indexOf(head);
    if (i < 0) throw new Error('нет секции ' + section);
    const insertAt = src.indexOf('\n', i + head.length) + 1;
    const out = src.slice(0, insertAt) + line + '\n' + src.slice(insertAt);
    this.fs.writeFileSync(this.file, out);
  }

  /** сохранение навыка (код/рецепт). Возвращает {ok, reason} — promote проверяется сразу. */
  saveSkill({ name, summary, code = null, level = 'draft', source = 'self' }) {
    if (!name || !summary) return { ok: false, reason: 'нужны name и summary' };
    const entry = { level, source, code };
    this.#append('skills', `- ${name}: ${summary}${code ? ` | code: \`${code}\`` : ''} [${level}|${source}]`);
    return { ok: true, entry };
  }

  /**
   * Поднять навык до validated. Отказываем, если в тексте есть привязка к
   * конкретному игроку или координатам — такой навык нерелевантен в другом мире
   * (правило из augi-craft: kb_save_skill refuses anything that names a person or a coordinate).
   */
  promote(name) {
    const skills = this.#sectionList('skills');
    const idx = skills.findIndex((s) => s.name === name);
    if (idx < 0) return { ok: false, reason: `навык «${name}» не найден` };
    const s = skills[idx];
    const text = `${s.name} ${s.summary} ${s.code ?? ''}`;
    if (PII.test(text) || NICK.test(text)) {
      return { ok: false, reason: 'навык привязан к координатам или нику игрока — оставьте draft, он не переносится в другой мир' };
    }
    const src = this.#read();
    this.fs.writeFileSync(this.file, src.replace(`[draft|${s.source}]`, `[validated|${s.source}]`));
    return { ok: true, reason: 'validated' };
  }

  addLesson({ what, why = null, tags = [] }) {
    if (!what) return { ok: false, reason: 'пустой урок' };
    this.#append('lessons', `- ${what}${why ? ` — ${why}` : ''}${tags.length ? ` {${tags.join(',')}}` : ''}`);
    return { ok: true };
  }

  episode({ task, outcome, notes = null }) {
    this.#append('episodes', `- ${new Date().toISOString().slice(0, 16)} | ${task} | ${outcome}${notes ? ` | ${notes}` : ''}`);
    return { ok: true };
  }

  /** поиск по перекрытию слов (без внешних эмбеддингов — работает офлайн) */
  recall(query, k = 5) {
    const q = tokens(query);
    const all = [...this.#sectionList('skills'), ...this.#sectionList('lessons')]
      .map((e) => ({ ...e, score: overlap(q, tokens(`${e.name ?? ''} ${e.summary ?? e.what ?? ''} ${(e.tags ?? []).join(' ')}`)) }))
      .filter((e) => e.score > 0)
      .sort((a, b) => b.score - a.score);
    return all.slice(0, k);
  }

  /** текст для системного промпта: сначала validated-навыки, потом уроки */
  render({ maxChars = 1800 } = {}) {
    const skills = this.#sectionList('skills');
    const ranked = [...skills].sort((a, b) => (b.level === 'validated') - (a.level === 'validated'));
    const lessons = this.#sectionList('lessons');
    const parts = [];
    if (ranked.length) parts.push('Навыки:\n' + ranked.slice(0, 8).map((s) => `- [${s.level}] ${s.name}: ${s.summary}`).join('\n'));
    if (lessons.length) parts.push('Уроки:\n' + lessons.slice(-8).map((l) => `- ${l.what}${l.summary ? ` — ${l.summary}` : ''}`).join('\n'));
    const out = parts.join('\n\n');
    return out.length > maxChars ? out.slice(0, maxChars) + '\n…' : out;
  }

  list(section) { return this.#sectionList(section); }
}

function parseEntry(line) {
  const body = line.replace(/^- /, '').trim();
  if (!body) return null;
  const lvl = /\[(draft|validated)\|([a-z]+)\]/.exec(body);
  const code = /code:\s*`([^`]+)`/.exec(body);
  const name = body.split(':')[0].trim();
  const summary = body.slice(name.length + 1).replace(/\s*\|?\s*code:[\s\S]*/, '').replace(/\[.*?\]/, '').trim();
  const why = /—\s*(.*)$/.exec(body);
  const tags = /\{([^}]*)\}/.exec(body);
  return {
    raw: body, name, summary,
    level: lvl?.[1] ?? 'draft', source: lvl?.[2] ?? 'self',
    code: code?.[1] ?? null,
    what: name, why: why?.[1]?.replace(/\[.*?\]/, '').trim() ?? null,
    tags: tags?.[1]?.split(',').map((t) => t.trim()).filter(Boolean) ?? [],
  };
}

function tokens(s) {
  return String(s).toLowerCase().replace(/[^\p{L}\p{N}\s_]/gu, ' ').split(/[\s_]+/).filter((w) => w.length > 2);
}
function overlap(a, b) {
  if (!a.length || !b.length) return 0;
  const set = new Set(b);
  return a.filter((w) => set.has(w)).length / Math.sqrt(a.length * b.length);
}
