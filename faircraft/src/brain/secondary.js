/**
 * SecondaryMind — «второй ИИ»: включается сам, когда основной мозг (GPT/Claude/локальная
 * модель) недоступен, и **доделывает задачу**, которую основной мозг начал.
 *
 * Это не «заглушка на регулярках». У него есть:
 *  · настоящий планировщик поверх книги рецептов версии (дерево целей gather/craft/smelt),
 *  · знания об инструментах (harvestLevel/itemLevel) — он понимает, что алмаз железной киркой
 *    добывается, а obsidian — только алмазной, и сначала идёт крафтить нужный инструмент;
 *  · собственный LLM-контур (secondBrain), если настроен второй эндпоинт — например ollama
 *    локально, когда облако легло;
 *  · и главное: все его действия идут через тот же Agent.execute → FairPlayGate. Он не может
 *    ни телепортироваться, ни копнуть за лимитом — «супер-умный» не значит «супер-читерный».
 *
 * Выключается одной настройкой: secondary: { enabled: false } (или offlinePolicy: 'idle').
 */

import { digProfile, harvestLevel, itemLevel, toolKind } from '../fairness/rules.js';
import { planSteps } from '../agent.js';

/** рус/англ → id предмета версии (уточняется по датасету, если он подключён) */
const WORD_ITEM = [
  [/железн|iron/i, 'iron_'],
  [/алмаз|diamond/i, 'diamond_'],
  [/золот|gold/i, 'gold_'],
  [/каменн|камень|stone|булыжник|cobble/i, 'stone_'],
  [/дерев|wood|доск|plank/i, 'wooden_'],
  [/незерит|netherite/i, 'netherite_'],
];
const NOUN_ITEM = [
  [/кирк|pickaxe/i, 'pickaxe'],
  [/топор|axe/i, 'axe'],
  [/меч|sword/i, 'sword'],
  [/лопат|shovel/i, 'shovel'],
  [/мотыг|hoe/i, 'hoe'],
  [/лом|helmet/i, 'helmet'],
  [/нагруд|chestplate/i, 'chestplate'],
  [/штаны|leggings/i, 'leggings'],
  [/ботинки|boots/i, 'boots'],
  [/верстак|workbench|crafting/i, 'crafting_table'],
  [/печ|furnace/i, 'furnace'],
  [/сундук|chest/i, 'chest'],
  [/факел|torch/i, 'torch'],
  [/ведро|bucket/i, 'bucket'],
];
const RAW_ITEM = [
  [/алмаз|diamond(?!_ore)/i, 'diamond'],
  [/угл|coal/i, 'coal'],
  [/железн|iron/i, 'iron_ore'],
  [/булыжник|cobble/i, 'cobblestone'],
  [/дерев|бревн|log|wood/i, 'oak_log'],
  [/земл|dirt/i, 'dirt'],
  [/песк|sand/i, 'sand'],
];
const MATERIAL_TIER = { wooden: 0, stone: 1, iron: 2, diamond: 3, netherite: 4, golden: 0, gold: 0 };
const TIER_NAME = ['wooden', 'stone', 'iron', 'diamond', 'netherite'];

/** @param {string} text цель/название → candidate id (по датасету версии, если есть) */
export function resolveItemName(text, recipes = null) {
  const t = String(text || '').toLowerCase();
  // 1) если в тексте уже есть настоящее id-имя версии («cobblestone», «iron_pickaxe») — берём самое длинное
  if (recipes?.isItem) {
    const tokens = t.replace(/[^a-z0-9_]+/g, ' ').split(/\s+/).filter(Boolean);
    const known = [];
    for (let i = 0; i < tokens.length; i++) {
      for (let len = 1; i + len <= tokens.length && len <= 3; len++) {
        const cand = tokens.slice(i, i + len).join('_');
        if (recipes.isItem(cand)) known.push(cand);
      }
    }
    if (known.length) return known.sort((a, b) => b.length - a.length)[0];
  }
  const material = WORD_ITEM.find(([re]) => re.test(t))?.[1]?.replace(/_$/, '') ?? null;
  const noun = NOUN_ITEM.find(([re]) => re.test(t))?.[1] ?? null;
  const raw = RAW_ITEM.find(([re]) => re.test(t))?.[1] ?? null;
  let guess = noun ? (material ? `${material}_${noun}` : noun) : raw ?? material ?? null;
  if (!guess) guess = t.replace(/[^a-z_0-9]/g, '');
  if (!recipes?.isItem) return guess;
  if (recipes.isItem(guess)) return guess;
  const alt = recipes.nearestName(guess, 1)[0];
  return alt ?? guess;
}

/** Какой уровень кирки/инструмента нужен, чтобы дроп не потерялся. */
export function requiredTool(blockName) {
  const need = harvestLevel(blockName);
  if (!need) return null;
  return {
    level: need,
    tier: TIER_NAME[MATERIAL_TIER[need] ?? 0] ?? 'stone',
    kind: toolKind(blockName) ?? 'pickaxe',
  };
}

export class SecondaryMind {
  /**
   * @param {{name:string, agent:object, recipes?:object, brain?:object|null,
   *          maxSteps?:number, yieldOnRecovery?:boolean, log?:function}} opts
   */
  constructor({ name = 'secondary', agent, recipes = null, brain = null, maxSteps = 60, yieldOnRecovery = true, allowApproach = true, log = () => {} } = {}) {
    this.name = name;
    this.agent = agent;
    this.recipes = recipes ?? agent?.recipes ?? null;
    this.brain = brain;              // второй мозг (свой транспорт/модель) — опционально
    this.maxSteps = maxSteps;
    this.yieldOnRecovery = yieldOnRecovery;
    this.log = log;
    this.allowApproach = allowApproach !== false;
    this.stats = { runs: 0, steps: 0, done: 0, blocked: 0, llmTurns: 0, plannerTurns: 0, actions: [] };
    this.enabled = true;
  }

  setEnabled(on) { this.enabled = Boolean(on); return this.enabled; }

  /**
   * Доделать цель. @param {{goal:string, observation?:object, history?:Array}} ctx
   * @returns {{outcome:string, done:boolean, did:string[], tasks:object[], reason?:string}}
   */
  async finishGoal({ goal, observation = null, history = [] }) {
    this.stats.runs++;
    const did = [];
    const tasks = this.plan(goal, observation);
    if (!tasks.length) return this.#out({ outcome: 'nothing-to-do', done: false, did, tasks });

    // пока работает вторичный интеллект, телу разрешаем подходить к ВИДИМОМУ (approachLimit тот же)
    const autonomyWas = this.agent.autonomy?.enabled;
    if (this.allowApproach !== false) this.agent.autonomy?.setEnabled?.(true);

    for (let step = 0; step < this.maxSteps; step++) {
      const obs = observation ?? await this.agent.observe();
      observation = null; // дальше — свежее наблюдение, а не снимок на входе

      const move = await this.decide(tasks, obs, goal, history);
      if (!move) {
        const stuck = tasks.filter((t) => t.status === 'blocked').map((t) => `${t.item}: ${t.note}`);
        const left = tasks.filter((t) => t.status === 'open');
        return this.#out({
          outcome: left.length ? 'blocked' : 'done',
          done: !left.length, did, tasks,
          reason: stuck[0] ?? (left.length ? `не решено: ${left.map((t) => t.item).join(', ')}` : null),
        });
      }
      if (move.done) return this.#out({ outcome: 'done', done: true, did, tasks });

      const res = await this.agent.execute(move.name, move.args);
      this.stats.steps++;
      this.stats.actions.push(`${move.name} ${move.args?.join(' ') ?? ''}`.trim());
      did.push(`${move.name} ${move.args?.join(' ') ?? ''} → ${res?.ok ? 'ok' : `отказ(${res?.code})`}`);
      if (res?.ok && countsOne(move)) this.stats.done++;
      else if (res?.code) this.stats.blocked++;

      // отказ = новая информация: перепланируем (нет инструмента → сначала инструмент)
      if (!res?.ok && res?.code === 'wrong_tool') this.replan(tasks, move, obs);
      this.recount(tasks, obs);
      if (this.agent.brain?.online && this.yieldOnRecovery) {
        return this.#out({ outcome: 'yield', done: false, did, tasks, reason: 'основной мозг вернулся — отдаю управление' });
      }
    }
    void autonomyWas;
    return this.#out({ outcome: 'max-steps', done: false, did, tasks });
  }

  /** единая точка выхода: заметка в сессию (чтобы основной мозг после возвращения читал факт), трассировка, автономия */
  #out(obj) {
    if (obj.did?.length) {
      const line = `вторичный интеллект (${obj.outcome}): ${obj.did.slice(-6).join('; ')}`;
      this.agent.session?.push?.('assistant', line);
      this.agent.trace?.push({ at: Date.now(), name: 'secondary', ok: Boolean(obj.done), code: obj.outcome, note: obj.reason ?? null });
      this.log(line);
    }
    this.#restore(this.agent);
    return obj;
  }

  /** вернуть автономию в прежнее состояние (мозг ещё лег — не копаем без решения) */
  #restore(body) {
    if (body?.autonomy?.setEnabled && this.agent.brain?.online) body.autonomy.setEnabled(true);
    else if (body?.autonomy?.setEnabled && this.allowApproach === false) body.autonomy.setEnabled(false);
  }

  /** декомпозиция цели в очередь задач (craft/collect/smelt) по книге рецептов версии */
  plan(goal, observation) {
    const tasks = [];
    const text = String(goal ?? '');
    const wantCount = Number(/(\d+)/.exec(text)?.[1] ?? 1) || 1;
    const craftTarget = /(сделай|сваргани|крафти|собери из|craft|make|create|получи)/i.test(text);
    const itemName = resolveItemName(text.replace(/\d+/g, ''), this.recipes);

    if (craftTarget && this.recipes?.knows?.(itemName)) {
      tasks.push({ kind: 'craft', item: itemName, count: wantCount, status: 'open' });
    } else {
      tasks.push({ kind: 'collect', item: itemName, count: wantCount, status: 'open', seen: 0 });
    }

    // разворачиваем крафт в дерево: сначала добыть/сделать ингредиенты
    const expanded = [];
    for (const t of tasks) expanded.push(...this.expand(t));
    return expanded;
  }

  expand(task, depth = 0, seenSet = new Set()) {
    if (depth > 4 || !task.item || seenSet.has(task.item)) return [task];
    if (task.kind !== 'craft' && task.kind !== 'smelt') {
      // чтобы копать руду, нужен инструмент — планируем его заранее
      const toolTask = this.toolPrerequisite(task.item);
      return toolTask ? [...this.expand(toolTask, depth + 1, seenSet), task] : [task];
    }
    const inv = this.agent.bot.inventoryList?.() ?? [];
    const gap = this.recipes?.missing?.(task.item, inv);
    const tree = this.recipes?.plan?.(task.item, { inventory: inv });
    if (!tree || tree.status === 'gather') return [{ ...task, kind: 'collect' }];
    const subs = [];
    seenSet.add(task.item);
    for (const [name, count] of Object.entries(tree.needs ?? {})) {
      const have = inv.reduce((a, i) => a + (i.name === name ? i.count : 0), 0);
      const need = Math.max(0, count - have);
      if (!need && name !== task.item) continue;
      const via = this.recipes?.missing?.(name, inv)?.recipe?.where;
      const sub = this.recipes?.knows?.(name)
        ? { kind: via === 'furnace' ? 'smelt' : 'craft', item: name, count: need, status: 'open' }
        : { kind: 'collect', item: name, count: need, status: 'open', seen: 0 };
      subs.push(...this.expand(sub, depth + 1, seenSet));
    }
    if (task.kind === 'smelt') subs.push(...this.smeltSupport(task));
    return [...subs, task];
  }

  /** печь + топливо для плавки */
  smeltSupport(task) {
    const out = [];
    const inv = this.agent.bot.inventoryList?.() ?? [];
    const has = (n) => inv.reduce((a, i) => a + (i.name === n ? i.count : 0), 0) > 0;
    if (!has('furnace') && this.recipes?.knows?.('furnace')) out.push({ kind: 'craft', item: 'furnace', count: 1, status: 'open' });
    if (!has('coal') && !has('charcoal') && this.recipes?.knows?.('charcoal')) {
      out.push({ kind: 'collect', item: 'coal_ore', count: 1, status: 'open', seen: 0, note: 'топливо' });
    }
    return out;
  }

  /** «diamond_ore железной киркой не добывается» → сначала крафт инструмента */
  toolPrerequisite(blockName) {
    const need = requiredTool(blockName);
    if (!need) return null;
    const held = this.agent.bot.state?.().heldItem ?? null;
    const kind = /pickaxe|axe|shovel|hoe/.test(held ?? '') ? held.split('_').slice(1).join('_') : null;
    const currentLevel = held ? itemLevel(held) : -1;
    const wantLevel = MATERIAL_TIER[need.tier] ?? 1;
    if ((need.kind ?? 'pickaxe') === kind && currentLevel >= wantLevel) return null;
    if (kind && currentLevel >= wantLevel && kind === 'pickaxe') return null;
    const toolName = `${need.tier}_${need.kind ?? 'pickaxe'}`;
    if (!this.recipes?.knows?.(toolName)) return null;
    return { kind: 'craft', item: toolName, count: 1, status: 'open', note: `нужен ${toolName} для ${blockName}` };
  }

  /** один ход: сначала второй мозг (если есть), иначе планировщик */
  async decide(tasks, obs, goal, history) {
    if (this.brain) {
      const viaLlm = await this.#thinkWithLlm(tasks, obs, goal, history);
      if (viaLlm) return viaLlm;
    }
    return this.#thinkWithPlanner(tasks, obs);
  }

  async #thinkWithLlm(tasks, obs, goal, history) {
    const open = tasks.filter((t) => t.status === 'open');
    if (!open.length) return null;
    const sys = [
      `Ты — ${this.name}, вторичный интеллект faircraft. Основной мозг недоступен, ты доделываешь его задачу.`,
      `Правила мира: рич ${this.agent.rules?.reach?.block ?? 4.5} блока, летать/телепортироваться/копать сквозь стены нельзя.`,
      `Задача: ${goal}`, `Очередь: ${open.map((t) => `${t.kind}:${t.item}×${t.count}`).join(', ')}`,
      `Наблюдение: ${JSON.stringify({ ...obs, visible_blocks: obs.visible_blocks?.slice(0, 40) })}`,
      `Отвечай 1-3 строками !команда аргументы.`,
    ].join('\n');
    const r = await this.brain.complete({ messages: [{ role: 'user', content: goal }], system: sys, kind: 'secondary', state: obs });
    if (!r?.ok) return null;
    const steps = planSteps(r.text).filter((s) => s.kind === 'tool');
    if (!steps.length) return null;
    this.stats.llmTurns++;
    const [first] = steps;
    return { name: first.name, args: first.args, raw: first.raw, via: 'llm' };
  }

  #thinkWithPlanner(tasks, obs) {
    this.stats.plannerTurns++;
    for (const task of tasks) {
      if (task.status !== 'open') continue;
      const inv = this.agent.bot.inventoryList?.() ?? [];
      const have = inv.reduce((a, i) => a + (i.name === task.item ? i.count : 0), 0);

      if (task.kind === 'collect') {
        if (have >= task.count) { task.status = 'done'; continue; }
        const pick = this.pickTarget(task, obs);
        if (!pick) { task.status = 'blocked'; task.note = `не вижу ${task.item} в observation (без X-ray)`; continue; }
        // далеко, но видно → не телепорт и не «иди в координату», а легальный сбор телом
        if (pick.tooFar) return { name: 'collect', args: [task.item, String(task.count ?? 1)], task, via: 'planner' };
        return { name: 'dig', args: [`${pick.block.x},${pick.block.y},${pick.block.z}`], task, via: 'planner' };
      }

      if (task.kind === 'craft' || task.kind === 'smelt') {
        const gap = this.recipes?.missing?.(task.item, inv);
        if (gap?.ok && !gap.empty) {
          // ингредиентов нет: превращаем недостающее в задачи-сборы
          for (const m of gap.miss) {
            if (!tasks.some((t) => t.item === m.name)) {
              const sub = this.recipes?.knows?.(m.name)
                ? { kind: 'craft', item: m.name, count: m.short, status: 'open' }
                : { kind: 'collect', item: m.name, count: m.short, status: 'open', seen: 0 };
              tasks.push(...this.expand(sub, 1, new Set([task.item])));
            }
          }
          continue;
        }
        return { name: 'craft', args: [task.item, String(task.count ?? 1)], task, via: 'planner' };
      }
    }
    return null;
  }

  /** выбор блока из того, что реально видно (никакого X-ray): сначала ближайший и «правильный» */
  pickTarget(task, obs) {
    const blocks = obs?.visible_blocks ?? [];
    const held = this.agent.bot.state?.().heldItem ?? null;
    const reach = this.agent.rules?.reach?.block ?? 4.5;
    const variants = [task.item, `${task.item}_ore`, `deepslate_${task.item}`, `deepslate_${task.item}_ore`]
      .filter((v, i, a) => v && a.indexOf(v) === i);
    const cand = blocks
      .map((b) => ({ b, dist: Math.hypot(b.x + 0.5 - (obs.feet?.x ?? 0), b.y + 0.5 - (obs.feet?.y ?? 0), b.z + 0.5 - (obs.feet?.z ?? 0)) }))
      .filter(({ b }) => variants.some((v) => b.name === v || b.name.includes(v)))
      .sort((a, b) => a.dist - b.dist);
    if (!cand.length) return null;
    if (cand[0].dist > reach) return { tooFar: true, block: cand[0].b, dist: cand[0].dist };
    // если инструмент не подходит по harvest level — не тратим время, пусть планировщик сначала сделает инструмент
    const best = cand[0].b;
    const prof = digProfile({ block: best.name, item: held });
    if (prof.harvestable === false && !task.replanned) { task.replanned = true; task.status = 'open'; task.needTool = prof.required; }
    return { block: best, dist: cand[0].dist };
  }

  /** wrong_tool → вставляем задачу «сделать инструмент» в начало очереди */
  replan(tasks, move, obs) {
    const target = obs?.visible_blocks?.find((b) => `${b.x},${b.y},${b.z}` === move.args?.[0]);
    const toolTask = this.toolPrerequisite(target?.name ?? move.args?.[0] ?? 'stone');
    if (!toolTask) return;
    const idx = tasks.findIndex((t) => t === move.task);
    toolTask.status = 'open';
    tasks.splice(idx < 0 ? 0 : idx, 0, toolTask);
    this.log(`вторичный: нужен ${toolTask.item} — ставлю в начало очереди`);
  }

  /** пересчёт статусов по актуальному инвентарю */
  recount(tasks, obs) {
    const inv = this.agent.bot.inventoryList?.() ?? [];
    for (const t of tasks) {
      if (t.status === 'done') continue;
      const have = inv.reduce((a, i) => a + (i.name === t.item ? i.count : 0), 0);
      if (t.kind === 'collect' && have >= (t.count ?? 1)) t.status = 'done';
      if ((t.kind === 'craft' || t.kind === 'smelt') && have >= (t.count ?? 1)) t.status = 'done';
    }
  }

  report() {
    return {
      name: this.name, enabled: this.enabled, llm: this.brain ? 'второй мозг подключён' : 'нет (только планировщик)',
      runs: this.stats.runs, steps: this.stats.steps, plannerTurns: this.stats.plannerTurns,
      llmTurns: this.stats.llmTurns, blocked: this.stats.blocked, last: this.stats.actions.slice(-6),
    };
  }
}

function countsOne(move) { return move.name === 'dig' || move.name === 'craft'; }
