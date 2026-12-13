/**
 * Agent — цикл «наблюдение → решение → легальное действие → учиться на отказе».
 *
 * Что здесь берётся из скачанных проектов:
 *  · mindcraft        — параметризованные `!команды` вместо генерации кода, профили, история
 *  · golemkit         — многослойное понимание (паттерны → overlap → LLM), приоритеты, «мозги»
 *  · agent-harness    — сессия переживает рестарт, отказ модели не идёт в чат
 *  · augi-craft       — общая база знаний: навыки/уроки/эпизоды, promote с запретом ников и координат
 *  · mc_aiplayer      — принцип «правила исполняет не модель, а исполняющий слой»
 *  + FairPlayGate/Perception/MotionAuditor — собственные, под требования «не летать, не копать за лимитом,
 *    без X-ray, приседать когда встать нельзя».
 */

import { ToolRegistry, parseCommands } from './tools.js';

/**
 * Разбор ответа модели: строки `!команда` + строки, начинающиеся с `/`.
 * Последние — не «команда», а попытка выйти в консоль сервера: её нужно отклонить
 * и записать в историю, иначе модель будет крутить цикл «/tp ...» до упора.
 */
export function planSteps(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const steps = parseCommands(lines.join('\n')).map((c) => ({ kind: 'tool', ...c }));
  for (const l of lines) if (l.startsWith('/')) steps.push({ kind: 'slash', raw: l, name: l.split(/\s+/)[0], args: [] });
  return steps;
}
import { resolve as resolveIntent } from './brain/intents.js';
import { VANILLA } from './fairness/rules.js';

const OFFLINE_LINE = 'мозг временно недоступен';

export class Agent {
  constructor({
    name = 'andy',
    role = null,
    bot,
    gate,
    perception,
    brain = null,
    kb = null,
    session = null,
    guard = null,
    tools = new ToolRegistry(),
    maxIterations = 8,
    rules = VANILLA,
    log = (m) => console.log(`[${name}] ${m}`),
  }) {
    this.name = name;
    this.role = role;
    this.bot = bot;
    this.gate = gate;
    this.perception = perception;
    this.brain = brain;
    this.kb = kb;
    this.session = session;
    this.guard = guard;
    this.tools = tools;
    this.maxIterations = maxIterations;
    this.rules = rules;
    this.log = log;
    this.trace = [];
  }

  /** системный промпт: кто я, что вижу, чем могу, чего мне нельзя */
  systemPrompt() {
    const r = this.rules;
    const learned = this.kb ? this.kb.render() : '';
    return [
      `Ты — ${this.name}${this.role?.personality ? `, ${this.role.personality}` : ''}. Играешь в Minecraft Java по-честному, как игрок в выживании.`,
      `Команды: ${this.tools.describe()}`,
      `Правила мира, которые сервер не пропустит: блок можно ломать на дистанции ≤${r.reach.block} блоков от глаз, только по открытой грани с прямой видимостью; ` +
      `если над головой блок и встать нельзя — сначала !crouch on; бить сущности — ≤${r.reach.entity} блоков; ` +
      `телепорты, /give, /tp, полёты, мгновенная ломка и копка сквозь стены недоступны в принципе.`,
      `Ты не знаешь, что под землёй и в невыгруженных чанках: ориентируйся на observation.blocks.`,
      learned ? learned : '',
      `Отвечай только строками вида !команда аргументы (одна на строку) и, при необходимости, одной короткой фразой в чат.`,
    ].filter(Boolean).join('\n\n');
  }

  async observe() {
    const st = this.bot.state();
    const snap = this.perception.observe(st);
    return {
      feet: round3(st.feet), sneaking: st.sneaking, headBlocked: st.headBlocked,
      onGround: st.onGround, heldItem: st.heldItem, health: st.health, food: st.food,
      inventory: this.bot.inventoryList?.() ?? [],
      visible_blocks: snap.blocks.slice(0, 60),
      hidden: snap.truncated ? `ещё ${snap.blocks.length - 60}+ (не показаны)` : null,
    };
  }

  async #ask(modelMessages) {
    if (!this.brain) return { ok: false, code: 'no_brain' };
    return this.brain.complete({ messages: modelMessages, system: this.systemPrompt(), kind: 'plan' });
  }

  /** одна команда игрока → ответ + действия. При офлайне мозга — детерминированный слой. */
  async handle(text) {
    this.session?.push('user', text);
    const intent = await resolveIntent(text, {
      brain: this.brain,
      examples: this.kb?.list('skills').map((s) => ({ text: s.summary, intent: s.name })) ?? [],
      llmResolver: null,
    });

    if (!this.brain?.online && intent.confidence >= 0.6) {
      const res = await this.execute(intent.intent, intentSlots(intent));
      this.guard?.once('offline-action', `${OFFLINE_LINE}, но ${intent.intent} выполняю сам`);
      return { mode: 'intents', intent, result: res };
    }

    const brainRes = await this.#ask([...this.session?.window({ maxTurns: 12 }) ?? [], { role: 'user', content: text }]);
    if (!brainRes.ok) {
      // никаких «My brain disconnected» в чат — одна строка на весь сбой, дальше тихая деградация
      this.guard?.once('offline', `${OFFLINE_LINE} (${brainRes.code}): перехожу на простые команды`);
      const fallback = await resolveIntent(text, { threshold: 0.5, examples: [] });
      if (fallback.intent !== 'unknown' && fallback.intent !== 'chat') {
        const res = await this.execute(fallback.intent, intentSlots(fallback));
        return { mode: 'intents-fallback', intent: fallback, result: res };
      }
      return { mode: 'silent', reason: brainRes.code };
    }

    const results = [];
    for (const c of planSteps(brainRes.text)) results.push(await this.execute(c, c.args));
    const spoken = brainRes.text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('!')).join(' ').trim();
    if (spoken) this.guard?.say(spoken.slice(0, 240));
    this.session?.push('assistant', brainRes.text);
    return { mode: 'llm', text: brainRes.text, results };
  }

  /** автономная цель с обучением и защитой от зацикливания */
  async runGoal(goal, { maxIterations = this.maxIterations } = {}) {
    const started = { ...this.bot.state() };
    const history = [];
    let lastProgress = 0, stalls = 0;
    const denialRuns = new Map();

    this.session?.saveState({ goal, counters: {} });
    for (let i = 1; i <= maxIterations; i++) {
      const observation = await this.observe();
      const messages = [
        { role: 'user', content: `Цель: ${goal}` },
        { role: 'assistant', content: `Наблюдение: ${JSON.stringify(observation)}` },
      ];
      if (history.length) messages.push({ role: 'user', content: 'Результаты прошлых шагов:\n' + history.slice(-4).map((h) => h.line).join('\n') });
      const stallsHint = stalls >= 2
        ? 'Ты топчешься: ни прогресса, ни новых блоков. Смени стратегию — подойди, посмотри, или выбери другую цель/блок.' : null;
      if (stallsHint) messages.push({ role: 'user', content: stallsHint });

      const brainRes = await this.#ask(messages);
      if (!brainRes.ok) {
        this.guard?.once('offline', `${OFFLINE_LINE} (${brainRes.code}) — добираю простыми правилами`);
        const auto = await this.#deterministicStep(goal, observation);
        history.push({ line: `авто: ${JSON.stringify(auto)}` });
        if (auto.done) return this.#finish(goal, 'auto-complete', history, i);
        if (i >= maxIterations) return this.#finish(goal, 'brain-offline', history, i);
        continue;
      }

      const steps = planSteps(brainRes.text);
      if (!steps.length) {
        const spoken = brainRes.text.trim().slice(0, 200);
        this.guard?.say(spoken);
        return this.#finish(goal, 'no-commands', history, i, spoken);
      }

      let progress = 0;
      for (const c of steps) {
        const res = await this.execute(c, c.args);
        if (res.ok) progress++;
        const hint = res.ok ? 'ok' : `отказ(${res.code}): ${res.reason}${res.fix ? ` → ${res.fix}` : ''}`;
        history.push({ ok: res.ok, line: `${c.raw} → ${hint}` });
        if (!res.ok) {
          const n = (denialRuns.get(res.code) ?? 0) + 1;
          denialRuns.set(res.code, n);
          if (n === 3 && this.kb) {
            // три одинаковых отказа = урок, чтобы в следующем заходе модель не повторяла
            this.kb.addLesson({ what: `${res.code}: ${res.reason}`, why: res.fix ?? null, tags: [c.name] });
            this.log(`урок записан: ${res.code}`);
          }
          if (n >= 4) return this.#finish(goal, 'blocked', history, i, `${res.code}: ${res.fix ?? res.reason}`);
        }
      }

      const moved = progress > 0;
      stalls = moved ? 0 : stalls + 1;
      lastProgress += progress;
      this.session?.saveState({ goal, counters: { steps: i, actions: lastProgress, stalls } });
      if (await this.goalReached(goal)) return this.#finish(goal, 'done', history, i);
    }
    return this.#finish(goal, 'max-iterations', history, maxIterations);
  }

  /** если LLM нет/упал — простая, но полезная автоматика (порт reflexes/NPC-слоя golemkit) */
  async #deterministicStep(goal, observation) {
    const want = /(\d+)\s*(блоков|шт)?\s*([a-z_а-яё]+)/i.exec(goal);
    const itemName = want ? normaliseItem(want[3]) : null;
    if (itemName) {
      const count = want ? Number(want[1]) || 1 : 1;
      const res = await this.bot.collectVisible(itemName, count, { gate: this.gate, perception: this.perception });
      return { done: res.collected >= count, ...res };
    }
    return { done: false, note: 'нужна цель вида «добыть 8 stone»' };
  }

  async goalReached(goal) {
    const m = /(\d+)\s*[a-z_а-яё]*/i.exec(goal);
    const want = m ? Number(m[1]) : null;
    const name = goal.match(/(?:добыть|собери|mine|collect|get)\s+(?:\d+\s+)?([a-z_а-яё]+)/i)?.[1];
    if (!want || !name) return false;
    const item = normaliseItem(name);
    if ((this.bot.count?.(item) ?? 0) >= want) return true;
    return Boolean(this.bot.inventoryList?.().some((i) => String(i.name).includes(item) && i.count >= want));
  }

  /** исполнение одного шага с гейтом, аудитом и записью в след */
  async execute(step, args = []) {
    const name = typeof step === 'string' ? step : step?.name;
    // синхронизируем позу перед проверкой: смена приседа/предмета должна попасть в гейт сразу
    if (typeof this.bot.state === 'function') this.gate.setState(this.bot.state());
    if (typeof step === 'object' && step?.kind === 'slash') {
      const v = this.gate.checkCommand({ command: step.raw });
      this.trace.push({ at: Date.now(), name: step.raw, ok: v.ok, code: v.code ?? null });
      return v.ok ? { ok: false, code: 'command', reason: 'команда выполнена?' } : v;
    }
    const tool = this.tools.resolve(name);
    if (!tool) return { ok: false, code: 'unknown_tool', reason: `нет команды !${name}`, fix: `доступно: ${[...this.tools.tools.keys()].join(', ')}` };
    if (tool.gate) {
      // общие проверки позы: агент не должен стоять внутри блока
      const posture = this.gate.checkPosture();
      if (!posture.ok) return posture;
    }
    const res = await tool.run({ bot: this.bot, gate: this.gate, perception: this.perception, kb: this.kb, guard: this.guard, rules: this.rules }, args);
    if (typeof this.bot.state === 'function') this.gate.setState(this.bot.state());
    this.trace.push({ at: Date.now(), name, args, ok: Boolean(res?.ok), code: res?.code ?? null });
    if (res?.ok && tool.name === 'dig' && this.kb) {
      this.kb.saveSkill({ name: `dig@${res.observation?.removed?.y ?? '?'}`, summary: `копка блока на высоте ${res.observation?.removed?.y}, присед=${this.bot.state().sneaking}` });
    }
    return res;
  }

  #finish(goal, outcome, history, steps, note = null) {
    const g = this.gate.summary();
    const text = `цель «${goal}»: ${outcome} за ${steps} шагов; действий ${g.allowed}, отказов ${g.denied} (${Object.entries(g.byCode).map(([k, v]) => `${k}×${v}`).join(', ') || 'нет'})`;
    this.kb?.episode({ task: goal, outcome, notes: note });
    this.session?.saveState({ goal, counters: { outcome, steps, gate: g } });
    this.log(text);
    return { outcome, steps, gate: g, history, note };
  }
}

function intentSlots(intent) {
  const s = intent.slots ?? {};
  if (intent.intent === 'mine' || intent.intent === 'collect') return [s.item ?? 'stone', String(s.count ?? 1)];
  if (intent.intent === 'goto') return [`${s.x},${s.y},${s.z}`];
  if (intent.intent === 'craft') return [s.item ?? 'planks', '1'];
  if (intent.intent === 'follow') return ['me'];
  if (intent.intent === 'stop') return [];
  return [];
}

function normaliseItem(raw) {
  const map = { железо: 'iron_ore', iron: 'iron_ore', алмаз: 'diamond_ore', diamond: 'diamond_ore', уголь: 'coal_ore', coal: 'coal_ore', камень: 'stone', stone: 'stone', булыжник: 'cobblestone', cobble: 'cobblestone', дерево: 'oak_log', wood: 'oak_log', бревно: 'oak_log', земля: 'dirt', dirt: 'dirt', песок: 'sand', sand: 'sand' };
  const k = String(raw).toLowerCase();
  return map[k] ?? k;
}

function round3(v) { return { x: +v.x.toFixed(2), y: +v.y.toFixed(2), z: +v.z.toFixed(2) }; }
