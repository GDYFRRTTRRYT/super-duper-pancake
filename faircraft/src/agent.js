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
import { tutorialBlock } from './data/tutorials.js';
import { createI18n } from './i18n.js';
import { HoloMind } from './brain/holo.js';
import { perceiveHazards, actionRisk } from './brain/hazards.js';

/**
 * Локальные команды знания: ответ идёт instantly, без обращения к модели.
 * Это самый большой выигрыш по скорости — «как сделать алмазную кирку» не требует LLM.
 */
const KNOWLEDGE_COMMANDS = new Set(['recipe', 'plan', 'craftables', 'guide', 'search', 'read', 'version']);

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
    policy = { modelMovement: false, approachAllowed: true, approachLimit: 16 },
    autonomy = null,
    recipes = null,
    search = null,
    tutorials = null,
    versionInfo = null,
    stream = true,
    toolsVerbose = false,
    /**
     * Что делать, когда основной мозг недоступен:
     *  'secondary' (default) — включается вторичный интеллект (src/brain/secondary.js) и доделывает цель;
     *  'idle'   — ничего не делаем, молча ждём восстановления;
     *  'fallback' — детерминированный intents-слой (старое поведение).
     */
    offlinePolicy = 'secondary',
    secondary = null,
    offlineGraceMs = 60000,
    idlePollMs = 1000,
    i18n = createI18n({ language: process.env.FAIRCRAFT_LANGUAGE ?? 'ru' }),
    tts = null,
    holo = new HoloMind({}),
    hologram = true,
    hazardSense = true,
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
    this.policy = { ...policy, autonomy };
    this.recipes = recipes;
    this.search = search;
    this.tutorials = tutorials;
    this.versionInfo = versionInfo;
    this.stream = stream;
    this.toolsVerbose = toolsVerbose;
    this.offlinePolicy = offlinePolicy;
    this.secondary = secondary;
    this.i18n = i18n ?? createI18n({ language: 'ru' });
    this.tts = tts;
    this.holo = holo ?? new HoloMind({});
    this.hologram = hologram !== false;
    this.hazardSense = hazardSense !== false;
    this.offlineGraceMs = offlineGraceMs;
    this.idlePollMs = idlePollMs;
    this.idle = { spans: 0, ms: 0, lastAt: null, resumed: 0 };
    this.offlineSince = null;
    this.log = log;
    this.trace = [];
  }

  /** системный промпт: кто я, что вижу, чем могу, чего мне нельзя — на выбранном языке */
  systemPrompt() {
    const r = this.rules;
    const t = this.i18n;
    const learned = this.kb ? this.kb.render() : '';
    return [
      t.prompt('who', this.name, this.role?.personality ?? null),
      `${t.prompt('commands')}: ${this.tools.describe({ verbose: this.toolsVerbose, i18n: t })}`,
      t.prompt('world', r.reach),
      t.prompt('vision'),
      this.policy?.modelMovement ? t.prompt('move', this.policy?.approachLimit ?? 16) : t.prompt('noMove', r.reach),
      t.prompt('autoMine'),
      t.prompt('fog'),
      this.versionInfo ? t.prompt('version', { resolved: this.versionInfo.resolved, requested: this.versionInfo.requested, protocol: this.versionInfo.protocol }) : '',
      this.recipes ? t.prompt('recipes') : '',
      this.search ? t.prompt('search') : '',
      this.hologram ? this.holo.renderPrompt({ levels: 2, span: 4 }) : '',
      this.hazardSense ? this.hazardPrompt() : '',
      this.tutorials ? this.tutorials.block(this.tutorialContext(), 2) : tutorialBlock(this.tutorialContext(), 2),
      learned ? learned : '',
      t.prompt('format'),
    ].filter(Boolean).join('\n\n');
  }

  /** строка об опасностях вокруг — модель думает не только о рецептах, но и о выживании */
  hazardPrompt() {
    const hz = this.hazards();
    if (!hz.list.length) return '';
    return `Опасности сейчас: ${hz.list.map((h) => (h.kind === 'mob_group' ? `${h.nearest.name}@${h.distance.toFixed(1)}` : h.kind)).join(', ')} (риск ${hz.score.toFixed(1)}). Рефлекс: ${hz.reflex.action} — ${hz.reflex.why}.`;
  }

  hazards() {
    if (!this.hazardSense) return { score: 0, list: [], worst: null, reflex: { action: 'none', why: '' } };
    const st = this.bot.state?.() ?? {};
    return perceiveHazards({
      world: this.bot.world, state: st, entities: this.bot.entities ?? [],
      inventory: this.bot.inventoryList?.() ?? [], time: this.bot.time?.() ?? null,
      dimension: st.dimension ?? 'overworld',
      lang: this.i18n?.lang ?? 'ru',
    });
  }

  /** контекст для подбора гида: последняя цель + коды отказов + что держим в руке */
  tutorialContext() {
    const denials = this.trace.slice(-6).map((t) => t.code).filter(Boolean).join(' ');
    const held = this.bot.state?.().heldItem ?? '';
    return [this._goal ?? '', denials, held].join(' ').trim();
  }

  async observe() {
    const st = this.bot.state();
    const snap = this.perception.refresh(this.bot);
    if (this.hologram) this.holo.remember({ ...snap, feet: st.feet, sneaking: st.sneaking });
    return {
      feet: round3(st.feet), sneaking: st.sneaking, headBlocked: st.headBlocked,
      onGround: st.onGround, heldItem: st.heldItem, health: st.health, food: st.food,
      inventory: this.bot.inventoryList?.() ?? [],
      visible_blocks: snap.blocks.slice(0, 80),
      valuables_visible: (snap.valuables ?? []).map((b) => `${b.name}@${b.x},${b.y},${b.z}`).slice(0, 12),
      changed_since_last: snap.lastDiff ?? null,
      hidden: snap.truncated ? `ещё ${Math.max(0, snap.stats.visible - 80)}+ (не показаны)` : null,
    };
  }

  async #ask(modelMessages) {
    if (!this.brain) return { ok: false, code: 'no_brain' };
    return this.brain.complete({ messages: modelMessages, system: this.systemPrompt(), kind: 'plan', state: modelMessages.at(-1)?.content });
  }

  /**
   * Инкрементальный ход: как только строка `!команда` закрыта переводом строки,
   * она исполняется, не дожидаясь конца генерации. Речь в чат идёт потоком.
   * Возвращает null, если транспорт не умеет стрим — зовущий падает на #ask.
   */
  async #askStream(modelMessages) {
    if (!this.brain || !this.stream || !this.brain.supportsStream?.()) return null;
    const results = [];
    let spoken = '';
    const r = await this.brain.completeStream({
      messages: modelMessages,
      system: this.systemPrompt(),
      kind: 'plan',
      onLine: async (line) => {
        const t = line.trim();
        if (!t) return;
        if (t.startsWith('!') || t.startsWith('/')) {
          for (const c of planSteps(t)) results.push(await this.execute(c, c.args));
        } else {
          spoken += (spoken ? ' ' : '') + t;
          this.speak(t, { intent: 'chat' });
        }
      },
    });
    if (!r || !r.ok) return { ok: false, code: r?.code ?? 'stream_failed', reason: r?.reason };
    return { ok: true, text: r.text, results, spoken, streamed: true, tokensPerSecond: r.tokensPerSecond, firstTokenMs: r.firstTokenMs };
  }

  /**
   * «Ничего не делаем, а потом продолжаем»: пока мозг лег, агент стоит —
   * ни команд, ни автономной копки, ни строк в чат. Как только транспорт отвечает,
   * цель подхватывается с того же места.
   * @returns {{online:boolean, waitedMs:number, timedOut?:boolean}}
   */
  async waitForBrain() {
    if (!this.brain) return { online: false, waitedMs: 0, reason: 'no_brain' };
    if (this.brain.online) return { online: true, waitedMs: 0 };
    if (this.offlinePolicy === 'fallback') return { online: false, waitedMs: 0, reason: 'fallback' };

    this.offlineSince = this.offlineSince ?? Date.now();
    this.autonomy?.setEnabled?.(false);
    const left = Math.max(this.idlePollMs, this.offlineGraceMs - (Date.now() - this.offlineSince));
    const r = await this.brain.waitOnline({ timeoutMs: left, pollMs: this.idlePollMs });
    this.idle.spans++;
    this.idle.ms += r.waitedMs ?? 0;
    this.idle.lastAt = Date.now();
    if (r.online) {
      this.offlineSince = null;
      this.idle.resumed++;
      this.autonomy?.setEnabled?.(true);
      this.log(this.i18n.prompt('brainBack', Math.round((r.waitedMs ?? 0) / 1000)) + (this._goal ? `: «${this._goal}»` : ''));
    }
    return r;
  }

  /**
   * Основной мозг лег. Возвращает:
   *  { mode:'yield' }   — мозг вернулся, продолжаем обычный цикл;
   *  { mode:'secondary', result } — вторичный интеллект отработал цель;
   *  { mode:'idle' }    — стоим молча (offlinePolicy: 'idle');
   *  { mode:'none' }    — политика 'fallback', зовущий делает своё.
   */
  async #onBrainOffline(goal = this._goal, observation = null, history = []) {
    if (this.offlinePolicy === 'fallback') return { mode: 'none' };

    if (this.offlinePolicy === 'secondary' && this.secondary?.enabled) {
      const r = await this.secondary.finishGoal({ goal, observation, history });
      this.#noteSecondary(r);
      if (r.outcome === 'yield') return { mode: 'yield' };
      if (r.outcome === 'done') return { mode: 'secondary', result: r };
      // вторичный упёрся → добавляем короткое ожидание основного мозга
      const wait = await this.waitForBrain();
      return wait.online ? { mode: 'yield' } : { mode: 'secondary', result: r };
    }

    const wait = await this.waitForBrain();
    return wait.online ? { mode: 'yield' } : { mode: 'idle', result: wait };
  }

  /** SecondaryMind сам пишет заметку в сессию; здесь только отметка о переключении политика */
  #noteSecondary(r) {
    if (!r?.did?.length) return;
    this.trace.push({ at: Date.now(), name: 'secondary-handoff', ok: Boolean(r.done), code: r.outcome, note: r.reason ?? null });
  }

  /** знания без модели: мгновенный ответ, ноль токенов, ноль ожидания */
  async knowledgeAnswer(text) {
    const m = /^!(recipe|plan|craftables|guide|search|read|version)\b\s*(.*)$/i.exec(text.trim());
    if (!m) return null;
    const name = m[1].toLowerCase();
    const args = m[2] ? m[2].trim().split(/\s+/) : [];
    if (name === 'version') {
      const v = this.versionInfo ?? {};
      const L = v.versionsWithData ? `${v.versionsWithData.length} датасетов` : 'данных нет';
      return {
        mode: 'knowledge',
        text: `версия ${v.requested ?? 'не задана'} → данные ${v.resolved ?? '?'} `
          +`(протокол ${v.protocol ?? '?'}, ${L}, minecraft-data ${v.minecraftDataVersion ?? '?'})`
          + (v.newerThanDataset ? ' — запрошенная новее датасета, правила/рецепты ближайшей доступной' : '')
          + (v.versionsNote ? `\n${v.versionsNote}` : ''),
        results: [],
      };
    }
    if (!this.tools.resolve(name)) return null;
    const res = await this.execute({ name, args, raw: text.trim() }, args);
    const o = res.observation;
    let line = '';
    if (name === 'recipe' || name === 'plan') line = this.recipes?.explain?.(args[0], this.bot.inventoryList?.() ?? [], o) ?? JSON.stringify(o).slice(0, 400);
    else if (name === 'craftables') line = `могу скрафтить: ${(o?.items ?? []).join(', ') || 'ничего'}`;
    else if (name === 'guide') line = o?.guide ? `${o.guide.title}: ${o.guide.steps.join(' → ')}` : `туториала «${args[0]}» нет; темы: ${this.tutorials?.topics?.().join(', ')}`;
    else if (name === 'search') line = (o?.results ?? []).map((r, i) => `${i + 1}. ${r.title} — ${r.url}`).join('\n') || `ничего не найдено (${res.code ?? 'пусто'})`;
    else if (name === 'read') line = o?.snippet ? `${o.title} — ${o.snippet.slice(0, 700)}` : JSON.stringify(res).slice(0, 400);
    return { mode: 'knowledge', ok: res.ok !== false, text: line, result: res, results: [res] };
  }

  /** сказать вслух: в чат (через guard) и в озвучку (если включена) */
  speak(text, { intent = null } = {}) {
    const line = String(text ?? '').trim();
    if (!line) return { said: false };
    const delivered = this.guard?.say(line.slice(0, 240)) ?? this.bot.chat?.(line);
    if (this.tts) void this.tts.speak(line, { intent, lang: this.i18n.bcp47 });
    return { said: true, delivered };
  }

  /** одна команда игрока → ответ + действия. При офлайне мозга — детерминированный слой. */
  async handle(text) {
    // Читерская/операторская команда — отказ сразу, ещё до того как за неё возьмётся
    // какой-либо интеллект (онлайн-мозг или вторичный): «сделай мне diamond» через /give — не игра.
    const OP_LINE = String(text ?? '').trim();
    if (OP_LINE.startsWith('/') || /^(give|tp|setblock|fill|gamemode|kill|effect|enchant|time set|weather|op)\b/i.test(OP_LINE)) {
      const verdict = this.gate.checkCommand({ command: OP_LINE, raw: OP_LINE });
      this.trace?.push?.({ at: Date.now(), name: 'refused', code: verdict.code ?? 'command', note: OP_LINE.slice(0, 60) });
      this.log(`отказ в операторской команде: ${OP_LINE.slice(0, 60)} (${verdict.code})`);
      this.session?.push('user', text);
      return { mode: 'refused', ok: false, results: [verdict], verdict };
    }
    if (KNOWLEDGE_COMMANDS.has(text.trim().split(/\s+/)[0].replace(/^!/, '').toLowerCase())) {
      const fast = await this.knowledgeAnswer(text);
      if (fast) {
        if (fast.text) this.guard?.say(fast.text.slice(0, 900));
        this.session?.push('user', text);
        this.session?.push('assistant', fast.text);
        return fast;
      }
    }
    if (this.offlinePolicy !== 'fallback' && !this.brain?.online) {
      const r = await this.#onBrainOffline(null, null, []);
      if (r.mode === 'idle') {
        // ровно как просили: мозг лег и вторичный интеллект выключен → ничего не делаем.
        return { mode: 'idle', reason: this.brain?.lastError ?? 'brain_offline', waitedMs: r.result?.waitedMs ?? 0 };
      }
      if (r.mode === 'secondary') {
        const done = r.result?.done
          ? this.i18n.prompt('secondaryDone', (r.result.did ?? []).slice(-1)[0] ?? '—')
          : this.i18n.prompt('secondaryStop', r.result?.reason ?? r.result?.outcome);
        this.speak(done, { intent: 'secondary' });
        return { mode: 'secondary', ...r.result };
      }
    }
    this.session?.push('user', text);
    const intent = await resolveIntent(text, {
      brain: this.brain,
      examples: this.kb?.list('skills').map((s) => ({ text: s.summary, intent: s.name })) ?? [],
      llmResolver: null,
    });

    if (this.offlinePolicy === 'fallback' && !this.brain?.online && intent.confidence >= 0.6) {
      const res = await this.execute(intent.intent, intentSlots(intent));
      this.guard?.once('offline-action', `${OFFLINE_LINE}, но ${intent.intent} выполняю сам`);
      return { mode: 'intents', intent, result: res };
    }

    // зрение приходит само: модель получает наблюдение вместе с репликой игрока
    const observation = await this.observe();
    const chatMessages = [
      ...this.session?.window({ maxTurns: 12 }) ?? [],
      { role: 'assistant', content: `Наблюдение: ${JSON.stringify(observation)}` },
      { role: 'user', content: text },
    ];
    const streamed = await this.#askStream(chatMessages);
    if (streamed) {
      this.session?.push('assistant', streamed.text);
      return { mode: 'llm-stream', text: streamed.text, results: streamed.results, spoken: streamed.spoken, speed: { tokensPerSecond: streamed.tokensPerSecond, firstTokenMs: streamed.firstTokenMs } };
    }
    const brainRes = await this.#ask(chatMessages);
    if (!brainRes.ok) {
      if (this.offlinePolicy !== 'fallback') {
        const r = await this.#onBrainOffline(text, observation, []);
        if (r.mode === 'secondary') return { mode: 'secondary', ...r.result };
        return { mode: 'idle', reason: brainRes.code, waitedMs: r.result?.waitedMs ?? 0 };
      }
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
    if (spoken) this.speak(spoken, { intent: 'chat' });
    this.session?.push('assistant', brainRes.text);
    return { mode: 'llm', text: brainRes.text, results };
  }

  /** автономная цель с обучением и защитой от зацикливания */
  async runGoal(goal, { maxIterations = this.maxIterations } = {}) {
    this._goal = goal;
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

      if (this.offlinePolicy !== 'fallback' && !this.brain?.online) {
        const r = await this.#onBrainOffline(goal, observation, history);
        if (r.mode === 'yield') { i -= 1; continue; }
        if (r.mode === 'secondary') {
          const outcome = r.result.done ? 'secondary-done' : `secondary-${r.result.outcome}`;
          return this.#finish(goal, outcome, history, i, r.result.reason ?? null);
        }
        return this.#finish(goal, 'idle', history, i, `мозг недоступен: ${this.brain?.lastError ?? 'нет связи'}`);
      }
      const brainRes = (await this.#askStream(messages)) ?? (await this.#ask(messages));
      if (!brainRes.ok) {
        if (this.offlinePolicy !== 'fallback') {
          const r = await this.#onBrainOffline(goal, observation, history);
          if (r.mode === 'yield') { i -= 1; continue; }
          if (r.mode === 'secondary') {
            return this.#finish(goal, r.result.done ? 'secondary-done' : `secondary-${r.result.outcome}`, history, i, r.result.reason ?? null);
          }
          return this.#finish(goal, 'idle', history, i, `мозг недоступен: ${brainRes.reason ?? brainRes.code}`);
        }
        this.guard?.once('offline', `${OFFLINE_LINE} (${brainRes.code}) — добираю простыми правилами`);
        const auto = await this.#deterministicStep(goal, observation);
        history.push({ line: `авто: ${JSON.stringify(auto)}` });
        if (auto.done) return this.#finish(goal, 'auto-complete', history, i);
        if (i >= maxIterations) return this.#finish(goal, 'brain-offline', history, i);
        continue;
      }

      if (brainRes.streamed) {
        // команды уже исполнены потоком — остаётся посчитать прогресс и отписаться в историю
        let moved = 0;
        for (const res of brainRes.results) {
          if (res.ok) moved++;
          history.push({ ok: res.ok, line: `${res.raw ?? res.name ?? ''} → ${res.ok ? 'ok' : `отказ(${res.code}): ${res.reason}${res.fix ? ` → ${res.fix}` : ''}`}` });
          if (!res.ok && res.code) {
            const n = (denialRuns.get(res.code) ?? 0) + 1;
            denialRuns.set(res.code, n);
            if (n >= 4) return this.#finish(goal, 'blocked', history, i, `${res.code}: ${res.fix ?? res.reason}`);
          }
        }
        stalls = moved ? 0 : stalls + 1;
        lastProgress += moved;
        this.session?.saveState({ goal, counters: { steps: i, actions: lastProgress, stalls, streamed: true } });
        if (await this.goalReached(goal)) return this.#finish(goal, 'done-stream', history, i, brainRes.spoken ?? null);
        continue;
      }
      const steps = planSteps(brainRes.text);
      if (!steps.length) {
        const spoken = brainRes.text.trim().slice(0, 200);
        this.speak(spoken, { intent: 'chat' });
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
      const res = await this.bot.collectVisible(itemName, count, {
        gate: this.gate, perception: this.perception,
        allowApproach: this.policy.approachAllowed !== false,
      });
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
    if (name && this.tools.isMovement(name) && !this.tools.modelMovement) {
      this.gate.stats.denied++;
      this.gate.stats.byCode.movement_forbidden = (this.gate.stats.byCode.movement_forbidden ?? 0) + 1;
      return {
        ok: false, code: 'movement_forbidden', cheat: 'navigation',
        reason: 'идти к блоку по твоей команде нельзя — иначе навигация превращается в чит: можно «дойти» до координаты, которой ты не видела',
        fix: 'выбери цель из observation.visible_blocks (до 4.5 блока от глаз) — к дальней видимой руде тело подойдёт само',
      };
    }
    const tool = this.tools.resolve(name);
    if (!tool) return { ok: false, code: 'unknown_tool', reason: `нет команды !${name}`, fix: `доступно: ${[...this.tools.tools.keys()].join(', ')}` };
    if (tool.gate) {
      // общие проверки позы: агент не должен стоять внутри блока
      const posture = this.gate.checkPosture();
      if (!posture.ok) return posture;
    }
    // «опасно копать этот блок» — то же знание, что у вторичного интеллекта: лава под ногами,
    // сосулька над головой. Тело обязано отказаться от цели, а не только получить штраф в скоринге.
    let hzCache = null;
    const dangerOf = (b) => {
      if (!this.hazardSense) return { risk: 0 };
      hzCache ??= this.hazards();
      try { return actionRisk({ name: 'dig', target: b }, { world: this.bot.world, state: this.bot.state?.(), hazards: hzCache.list ?? [], lang: this.i18n?.lang }); } catch { return { risk: 0 }; }
    };
    const ctx = { bot: this.bot, gate: this.gate, perception: this.perception, kb: this.kb, guard: this.guard, rules: this.rules, recipes: this.recipes, search: this.search, tutorials: this.tutorials, version: this.versionInfo, hazards: dangerOf };
    let res = await tool.run(ctx, args);
    if (res && !res.ok && res.code && this.i18n?.lang !== 'ru') res = this.i18n.verdict(res);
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
