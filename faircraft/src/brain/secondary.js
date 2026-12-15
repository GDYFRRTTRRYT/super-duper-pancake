/**
 * SecondaryMind — «второй ИИ»: включается сам, когда основной мозг (GPT/Claude/локальная
 * модель) недоступен, и **доделывает задачу**, которую основной мозг начал.
 *
 * Это не «заглушка на регулярках». В нём живёт:
 *  · планировщик поверх книги рецептов версии (дерево целей gather/craft/smelt/build);
 *  · знания об инструментах (harvestLevel/itemLevel) — он понимает, что obsidian берётся
 *    только алмазной киркой, и сначала идёт крафтить инструмент;
 *  · модель опасностей (src/brain/hazards.js): сосульки/dripstone над головой, лава, обрыв,
 *    утопление, сыпучие блоки, криперы/скелеты/вардены, темнота — с конкретными уворотами;
 *  · голограмму мира (src/brain/holo.js): память о том, что уже видел, срезы этажей,
 *    чертежи построек и очередь установки блоков со сверкой «что уже стоит»;
 *  · реплики «мыслей вслух» (src/brain/corpus.js) — 24 000+ уникальных фраз, без повторов;
 *  · собственный LLM-контур (secondBrain), если настроен второй эндпоинт (например ollama);
 *  · и всё это идёт через тот же Agent.execute → FairPlayGate. Он не может ни телепортироваться,
 *    ни копнуть за лимитом: «умнее» не значит «читернее».
 *
 * Выключается одной настройкой: secondary: { enabled: false } (или offlinePolicy: 'idle').
 */

import { digProfile, harvestLevel, itemLevel, toolKind } from '../fairness/rules.js';
import { planSteps } from '../agent.js';
import { perceiveHazards, actionRisk } from './hazards.js';
import { fits, key } from '../fairness/world.js';
import { HoloMind, BLUEPRINT_NAMES } from './holo.js';
import { line as corpusLine, materialWord } from './corpus.js';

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
/** что дороже: влияет на выбор цели, когда видно несколько руд */
const VALUE = { diamond_ore: 90, deepslate_diamond_ore: 88, emerald_ore: 70, ancient_debris: 95, gold_ore: 50, deepslate_gold_ore: 48, iron_ore: 40, deepslate_iron_ore: 38, redstone_ore: 25, lapis_ore: 22, copper_ore: 14, coal_ore: 12, deepslate_coal_ore: 11 };

/** «построй X» → чертёж */
const BUILD_TRIGGER = [
  [/укрыти|перенощ|нор[куе]|занор|shelter|burrow|hole/i, 'shelter'],
  [/дом|избу|хиж|hut|house|base/i, 'hut'],
  [/лестниц|ступен|спуск|stair|spiral/i, 'staircase'],
  [/мост|bridge|перекид/i, 'bridge'],
  [/тоннел|коридор|шахт[уе]|ход[ку]?|tunnel|corridor/i, 'tunnel'],
  [/ферм|грядк|farm/i, 'farm'],
  [/портал|portal/i, 'portal'],
  [/склад|сундук|storage|chest room/i, 'storage'],
  [/построй|построить|build|сделай структуру/i, 'shelter'],
];

const BLUEPRINT_RU = { shelter: 'нора', hut: 'дом', staircase: 'лестница', bridge: 'мост', tunnel: 'тоннель', farm: 'ферма', portal: 'портал', storage: 'склад' };

const HUNGRY_AT = 10;
const FOOD_VALUE = { cooked_beef: 8, bread: 5, baked_potato: 6, cooked_porkchop: 8, cooked_chicken: 6, apple: 4, carrot: 3, cooked_mutton: 6 };
const FOODS = ['cooked_beef', 'beef', 'bread', 'apple', 'golden_apple', 'cooked_porkchop', 'carrot', 'baked_potato', 'cooked_chicken', 'melon_slice'];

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
   * @param {{name:string, agent:object, recipes?:object, brain?:object|null, holo?:HoloMind,
   *          maxSteps?:number, yieldOnRecovery?:boolean, allowApproach?:boolean,
   *          hazards?:boolean, thinkAloud?:boolean, language?:string, lookahead?:number,
   *          riskThreshold?:number, log?:function}} opts
   */
  constructor({
    name = 'secondary', agent, recipes = null, brain = null, holo = null, maxSteps = 120,
    yieldOnRecovery = true, allowApproach = true, hazards = true, thinkAloud = true,
    language = null, lookahead = 3, riskThreshold = 6, log = () => {},
  } = {}) {
    this.name = name;
    this.agent = agent;
    this.recipes = recipes ?? agent?.recipes ?? null;
    this.brain = brain;              // второй мозг (свой транспорт/модель) — опционально
    this.holo = holo ?? new HoloMind({});
    this.maxSteps = maxSteps;
    this.yieldOnRecovery = yieldOnRecovery;
    this.allowApproach = allowApproach !== false;
    this.useHazards = hazards !== false;
    this.thinkAloud = thinkAloud !== false;
    this.language = language ?? agent?.i18n?.lang ?? 'ru';
    this.lookahead = Number(lookahead) || 1;
    this.riskThreshold = Number(riskThreshold) || 6;
    this.log = log;
    this.thoughts = [];
    this.recent = new Set();
    /** анти-цикл: не уворачиваемся вечно от того, что не уходит */
    this.dodges = new Map();
    this.accepted = new Set();
    this.maxDodgesPerKind = 3;
    /** анти-цикл: подпись прогресса + счётчик повторов одной и той же команды */
    this.lastSig = null;
    this.stall = 0;
    this.repeat = new Map();
    this.maxStall = 4;
    this.stats = {
      runs: 0, steps: 0, done: 0, blocked: 0, llmTurns: 0, plannerTurns: 0, actions: [],
      dodges: 0, reflexes: {}, moved: 0, built: 0, hazardsSeen: 0, ate: 0, maxRisk: 0, thoughts: 0,
    };
    this.enabled = true;
  }

  setEnabled(on) { this.enabled = Boolean(on); return this.enabled; }
  setLanguage(lang) { this.language = lang ?? this.language; return this.language; }

  /** «думаю вслух»: строка из корпуса → в трассировку/UI (не в чат, чтобы не спамить) */
  think(kind, ctx = {}) {
    if (!this.thinkAloud) return null;
    const text = corpusLine(this.language, kind, ctx, { recent: this.recent, seed: `${this.stats.steps}|${kind}|${JSON.stringify(ctx).slice(0, 80)}` });
    this.thoughts.push({ at: Date.now(), kind, text });
    if (this.thoughts.length > 300) this.thoughts.shift();
    this.agent.trace?.push?.({ at: Date.now(), name: 'thought', code: kind, note: text });
    this.stats.thoughts++;
    return text;
  }

  /**
   * Доделать цель. @param {{goal:string, observation?:object, history?:Array}} ctx
   * @returns {{outcome:string, done:boolean, did:string[], tasks:object[], reason?:string, risks?:object}}
   */
  async finishGoal({ goal, observation = null, history = [] }) {
    this.stats.runs++;
    this.dodges.clear();
    this.accepted.clear();
    this.repeat.clear();
    this.stall = 0;
    this.lastSig = null;
    const did = [];
    const tasks = this.plan(goal, observation);
    if (!tasks.length) return this.#out({ outcome: 'nothing-to-do', done: false, did, tasks });

    const autonomyWas = this.agent.autonomy?.enabled !== false;
    if (this.allowApproach) this.agent.autonomy?.setEnabled?.(true);

    for (let step = 0; step < this.maxSteps; step++) {
      const obs = observation ?? await this.agent.observe();
      observation = null;
      this.holo.remember(obs);

      // ── если тело по какой-то причине внутри блока — сначала выбраться (иначе всё отказывает)
      const rescue = await this.#rescue();
      if (rescue) { did.push(rescue); continue; }

      // ── выживание раньше прогресса: еда, потом уворот от опасности
      const survival = await this.#survive(obs);
      if (survival) { did.push(survival); continue; }

      const move = await this.decide(tasks, obs, goal, history);
      if (!move) {
        const stuck = tasks.filter((t) => t.status === 'blocked').map((t) => `${t.item}: ${t.note}`);
        const left = tasks.filter((t) => t.status === 'open');
        // «всё заблокировано» — это НЕ выполнено: честно говорим blocked и почему
        const failed = stuck.length || left.length;
        return this.#out({
          outcome: failed ? 'blocked' : 'done',
          done: !failed, did, tasks,
          reason: stuck[0] ?? left.map((t) => t.note).filter(Boolean)[0] ?? (left.length ? `не решено: ${left.map((t) => t.item).join(', ')}` : null),
        });
      }
      if (move.done) return this.#out({ outcome: 'done', done: true, did, tasks });

      // уворот от опасности: сосулька, лава, обрыв, крипер — до того как копать
      if (this.useHazards) {
        const hz = this.hazards(obs);
        const kind = hz.worst?.kind ?? 'unknown';
        const tried = this.dodges.get(kind) ?? 0;
        if (hz.score < this.riskThreshold && this.dodges.size) this.dodges.clear();   // стихло — сбрасываем счётчик
        if (hz.score >= this.riskThreshold && hz.reflex.action !== 'none' && tried < this.maxDodgesPerKind) {
          this.stats.maxRisk = Math.max(this.stats.maxRisk, hz.score);
          this.stats.hazardsSeen++;
          const dodged = await this.#reflex(hz, obs);
          this.dodges.set(kind, tried + 1);
          if (dodged) {
            this.stats.dodges++;
            did.push(dodged);
            this.think('dodge', { block: hz.worst?.blocks?.[0]?.type ?? hz.worst?.kind, mob: hz.worst?.nearest?.name ?? null, reason: hz.reflex.why });
            continue;
          }
        }
        if (hz.score >= this.riskThreshold && tried >= this.maxDodgesPerKind && kind === 'mob_group' && (hz.worst?.nearest?.dist ?? 9) < 1.9) {
          // мобильный враг прилип: уходить надо, а не копать рядом. Останавливаем цель с объяснением.
          this.think('danger', { reason: hz.reflex.why ?? kind, mob: hz.worst?.nearest?.name ?? null });
          return this.#out({
            outcome: 'blocked', done: false, did, tasks,
            reason: `${hz.worst?.nearest?.name ?? 'моб'} в ${(hz.worst?.nearest?.dist ?? 0).toFixed(1)} блока — работать в упор нельзя, а отойти не получилось`,
          });
        } else if (hz.score >= this.riskThreshold && tried >= this.maxDodgesPerKind && !this.accepted.has(kind)) {
          // уворачивались, лучше не стало (моб стоит и не уходит) — не крутимся на месте:
          // принимаем риск и делаем работу, нов трейсе
          this.accepted.add(kind);
          this.traceRisk(kind, hz);
        }
      }

      const moveKey = `${move.name}|${(move.args ?? []).join(',')}`;
      this.repeat.set(moveKey, (this.repeat.get(moveKey) ?? 0) + 1);
      const res = await this.agent.execute(move.name, move.args);
      this.stats.steps++;
      if (move.fromMemory) {
        // память о «там была руда» израсходована: клетку убираем, чтобы не ходить второй раз
        this.holo.cells.delete(`${move.args?.[0]}`.split(',').map((v) => Number(v)).join(','));
      }
      const label = `${move.name} ${move.args?.join(' ') ?? ''}`.trim();
      this.stats.actions.push(label);
      did.push(`${label} → ${res?.ok ? 'ok' : `отказ(${res?.code})`}`);
      if (move.via === 'planner') this.stats.plannerTurns++;
      if (res?.ok && countsOne(move)) this.stats.done++;
      else if (res?.code) this.stats.blocked++;

      if (res?.ok && move.name === 'place') {
        this.stats.built++;
        if (move.cell) {
          move.task?.placed?.add(`${move.cell.x},${move.cell.y},${move.cell.z}`);
          // голограмма обязана знать о том, что построила: иначе «мысленная модель» отстаёт от мира
          this.holo.remember({ feet: this.agent.bot.state?.().feet, visible_blocks: [{ ...move.cell, name: move.args?.[2], solid: true }] });
        }
      }
      if (!res?.ok && move.name === 'place' && move.task) {
        move.task.fails = (move.task.fails ?? 0) + 1;
        // клетка занята телом/нет места — пропускаем её, а не долбим заново
        if (['inside_player', 'no_space', 'blocked_by_player', 'no_exposed_face'].includes(res.code) && move.cell) {
          move.task.placed.add(`${move.cell.x},${move.cell.y},${move.cell.z}`);
        }
      }
      this.think(thinkKind(move, res), {
        b: move.task?.item ?? null, a: move.name === 'place' ? move.args?.[2] : move.task?.item ?? null,
        item: move.args?.[2] ?? move.args?.[0] ?? move.task?.item ?? null,
        block: materialWord(this.language, move.args?.[2] ?? move.task?.item ?? null),
        b: move.task?.kind === 'build' ? (BLUEPRINT_RU[move.task.item] ?? move.task.item) : move.task?.item ?? null,
      });
      // отказ = новая информация: перепланируем (нет инструмента → сначала инструмент)
      if (!res?.ok && res?.code === 'wrong_tool') this.replan(tasks, move, obs);
      if (!res?.ok && res?.code === 'no_items') this.missingMaterials(tasks, move);
      if (!res?.ok && res?.code === 'memory_target') move.memory = false;
      this.recount(tasks, obs);

      // сторож прогресса: инвентарь не меняется 4 шага подряд → цели недостижимы, выходим честно
      const sig = this.signature(tasks);
      if (sig === this.lastSig) this.stall++; else { this.stall = 0; this.lastSig = sig; }
      if (this.stall === 2) this.invalidateMemories(tasks);
      if (this.stall >= this.maxStall) {
        for (const t of tasks) if (t.status === 'open') { t.status = 'blocked'; t.note = t.note ?? 'нет прогресса: не видно и нельзя достать'; }
        this.stall = 0;
        this.think('stuck', { reason: 'нет прогресса', b: tasks.find((t) => t.status === 'blocked')?.item });
      }
      // одна и та же команда 3 раза подряд = тупик, а не план
      if ((this.repeat.get(moveKey) ?? 0) >= 3 && move.task && move.task.status === 'open') {
        move.task.status = 'blocked';
        move.task.note = `повторяющаяся команда ${move.name} не даёт результата`;
        this.repeat.set(moveKey, 0);
      }
      if (this.agent.brain?.online && this.yieldOnRecovery) {
        return this.#out({ outcome: 'yield', done: false, did, tasks, reason: 'основной мозг вернулся — отдаю управление' });
      }
    }
    if (autonomyWas === false && !this.agent.brain?.online) this.agent.autonomy?.setEnabled?.(false);
    return this.#out({ outcome: 'max-steps', done: false, did, tasks, reason: `лимит шагов ${this.maxSteps}` });
  }

  /** записать в трассировку «риск принят» — видно в UI и в логе, но не в чате */
  traceRisk(kind, hz) {
    this.agent.trace?.push?.({ at: Date.now(), name: 'risk-accepted', code: kind, note: `риск ${hz.score.toFixed(1)}: ${hz.reflex.why ?? kind}` });
    this.think('danger', { reason: hz.reflex.why ?? kind, mob: hz.worst?.nearest?.name ?? null });
  }

  /** hazards: perceivedHazards по состоянию тела (кешируется на шаг) */
  hazards(obs = null) {
    const bot = this.agent.bot;
    return perceiveHazards({
      world: bot.world, state: bot.state?.(), entities: bot.entities ?? [],
      inventory: bot.inventoryList?.() ?? [], time: bot.time?.() ?? obs?.time ?? null,
      dimension: bot.state?.().dimension ?? 'overworld',
      lang: this.language,
    });
  }

  /** выбраться из твёрдой клетки: шаг на ближайшую свободную позицию (только легальный goto) */
  async #rescue() {
    const bot = this.agent.bot;
    const st = bot.state?.() ?? {};
    const world = bot.world;
    if (!world || !st.feet) return null;
    if (fits(world, st.feet, true)) return null;
    const fx = Math.floor(st.feet.x); const fz = Math.floor(st.feet.z); const fy = Math.floor(st.feet.y);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
      const cell = { x: fx + dx + 0.5, y: fy, z: fz + dz + 0.5 };
      if (!fits(world, cell, true) && !fits(world, cell, false)) continue;
      const gate = this.agent.gate;
      const v = gate?.checkMove?.({ to: cell, mode: 'walk' });
      if (v && !v.ok) continue;
      const res = await bot.goto?.(cell);
      if (!res?.ok) continue;
      gate?.setState?.(bot.state());
      this.stats.reflexes.rescued = (this.stats.reflexes.rescued ?? 0) + 1;
      this.think('dodge', { reason: 'тело было в блоке — вышел' });
      return `вышел из блока → ${cell.x},${cell.y},${cell.z}`;
    }
    return null;
  }

  /** здоровье/еда: если плохо — сначала поесть, потом всё остальное */
  async #survive(obs) {
    const bot = this.agent.bot;
    const st = bot.state?.() ?? {};
    const hungry = typeof st.food === 'number' && st.food <= HUNGRY_AT;
    const hurt = typeof st.health === 'number' && st.health <= 10;
    if (hungry || hurt) {
      const best = (bot.inventoryList?.() ?? [])
        .filter((i) => FOODS.includes(i.name) && i.count > 0)
        .sort((a, b) => (FOOD_VALUE[b.name] ?? 0) - (FOOD_VALUE[a.name] ?? 0))[0];
      const eat = bot.eat?.bind(bot) ?? bot.consume?.bind(bot);
      if (best && eat) {
        const res = await eat(best.name);
        if (res?.ok !== false) {
          this.stats.ate++;
          this.think('eat', { a: materialWord(this.language, best.name) });
          const now = bot.state?.() ?? {};
          return `съел ${best.name} (сытость ${st.food}→${now.food}, hp ${now.health})`;
        }
      }
      if (!best) this.think('want', { item: 'еда', qty: 1 });
      else if (!eat) this.think('stuck', { reason: 'тело не умеет есть' });
    }
    if (st.headBlocked && !st.sneaking) {
      await this.agent.execute('crouch', ['on']);
      return 'сел (блок над головой)';
    }
    return null;
  }

  /** рефлекс уворота — только легальные действия (гейт тот же) */
  async #reflex(hz, obs) {
    const { action, args, why } = hz.reflex;
    const bot = this.agent.bot;
    const st = bot.state?.();
    this.stats.reflexes[action] = (this.stats.reflexes[action] ?? 0) + 1;

    switch (action) {
      case 'step_aside': {
        const away = hz.worst?.pos ?? hz.worst?.nearest ?? { x: st.feet.x, y: st.feet.y, z: st.feet.z };
        const dx = Math.sign(st.feet.x - Math.floor(away.x ?? st.feet.x)) || 1;
        const dz = Math.sign(st.feet.z - Math.floor(away.z ?? st.feet.z)) || 1;
        for (const [ox, oz] of [[dx, 0], [0, dz], [dx, dz], [-dx, dz], [dx, -dz]]) {
          const cell = { x: Math.floor(st.feet.x) + ox * 2 + 0.5, y: st.feet.y, z: Math.floor(st.feet.z) + oz * 2 + 0.5 };
          if (await this.#moveTo(cell)) return `уворот (${why}) → ${cell.x},${cell.z}`;
        }
        return null;
      }
      case 'retreat': {
        const from = hz.worst?.nearest ?? hz.worst?.pos ?? { x: st.feet.x, z: st.feet.z };
        const vx = st.feet.x - (from.x ?? st.feet.x); const vz = st.feet.z - (from.z ?? st.feet.z);
        const len = Math.hypot(vx, vz) || 1;
        // отходить надо далеко: на 1.5 м крипер всё ещё «в упор», а на 5 м уже не мешает
        for (const meters of [Math.max(5, args?.meters ?? 5), 4, 3, 2]) {
          const cell = { x: st.feet.x + (vx / len) * meters, y: st.feet.y, z: st.feet.z + (vz / len) * meters };
          if (await this.#moveTo(cell)) return `отход на ${meters.toFixed(1)} (${why})`;
        }
        // направление отхода заблокировано — уходим вбок, а не стоим под ударом
        for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const cell = { x: Math.floor(st.feet.x) + ox * 4 + 0.5, y: st.feet.y, z: Math.floor(st.feet.z) + oz * 4 + 0.5 };
          if (await this.#moveTo(cell)) return `боковой отход (${why})`;
        }
        return null;
      }
      case 'sneak_away': {
        bot.setSneaking?.(true);
        const cell = { x: Math.floor(st.feet.x) + 2, y: st.feet.y, z: Math.floor(st.feet.z) };
        return (await this.#moveTo(cell)) ? `тихий отход приседом (${why})` : null;
      }
      case 'wall_up': {
        const item = args?.item ?? 'cobblestone';
        const have = (bot.inventoryList?.() ?? []).find((i) => i.name === item)?.count ?? 0;
        if (!have) return null;
        const p = { x: Math.floor(st.feet.x) + 1, y: Math.floor(st.feet.y), z: Math.floor(st.feet.z) };
        const r = await this.agent.execute('place', [`${p.x},${p.y},${p.z}`, 'up', item]);
        return r?.ok ? `поставил блок между собой и врагом (${why})` : null;
      }
      case 'attack': {
        const t = args?.target;
        if (!t) return null;
        const r = await this.agent.execute('attack', [`${t.x ?? 0},${t.y ?? 0},${t.z ?? 0}`]);
        return r?.ok ? `бью ${t.name} (${why})` : `не достал ${t.name} (${r?.code})`;
      }
      case 'place_torch': {
        const r = await this.agent.execute('place', [`${Math.floor(st.feet.x)},${Math.floor(st.feet.y)},${Math.floor(st.feet.z)}`, 'up', 'torch']);
        return r?.ok ? `поставил факел (${why})` : null;
      }
      case 'craft_torch': {
        const r = await this.agent.execute('craft', ['torch', '4']);
        return r?.ok ? 'скрафтил факелы' : null;
      }
      case 'staircase': case 'build_bridge': {
        const bp = this.holo.blueprint(action === 'staircase' ? 'staircase' : 'bridge', { at: st.feet, size: 4, facing: 'south' });
        if (!bp.ok) return null;
        const queue = this.holo.buildQueue(bp, { inventory: bot.inventoryList?.() ?? [] });
        const step0 = queue.place.find((q) => (bot.inventoryList?.() ?? []).some((i) => i.name === q.item && i.count > 0));
        if (!step0) return null;
        const r = await this.agent.execute('place', [`${step0.x},${step0.y},${step0.z}`, 'up', step0.item]);
        return r?.ok ? `${action}: поставил ${step0.item} по чертежу (${why})` : null;
      }
      case 'dig_self_cell': {
        const p = args?.pos;
        if (!p) return null;
        const r = await this.agent.execute('dig', [`${p.x},${p.y},${p.z}`]);
        return r?.ok ? `раскопал свою клетку (${why})` : null;
      }
      case 'use_bucket':
      case 'watch':
      default:
        return null;
    }
  }

  /** легальный шаг ногами: gate.checkMove → bot.goto (никаких телепортов) */
  async #moveTo(cell) {
    if (!this.allowApproach) return false;
    const gate = this.agent.gate;
    const bot = this.agent.bot;
    const v = gate?.checkMove?.({ to: cell, mode: 'walk' });
    if (v && !v.ok) { this.stats.reflexes[v.code] = (this.stats.reflexes[v.code] ?? 0) + 1; return false; }
    const res = await bot.goto?.(cell);
    if (!res?.ok) return false;
    this.stats.moved++;
    gate?.setState?.(bot.state());
    return true;
  }

  /** подпись прогресса: сколько есть по каждой открытой цели + что построено */
  signature(tasks) {
    const inv = this.agent.bot.inventoryList?.() ?? [];
    const have = (n) => inv.reduce((a, i) => a + (i.name === n ? i.count : 0), 0);
    return tasks.filter((t) => t.kind !== 'build').map((t) => `${t.item}:${have(t.item)}/${t.count ?? 1}`).join('|') + `#b${this.stats.built}`;
  }

  /** «ходил по памяти туда-сюда» → чистим воспоминания по этим предметам */
  invalidateMemories(tasks) {
    const names = new Set(tasks.filter((t) => t.status === 'open').map((t) => t.item));
    let dropped = 0;
    for (const [k, c] of this.holo.cells) {
      if (names.has(c.name) || [...names].some((n) => String(c.name).includes(String(n)))) { this.holo.cells.delete(k); dropped++; }
    }
    if (dropped) this.agent.trace?.push?.({ at: Date.now(), name: 'memory-invalidated', code: 'holo', note: `убрано ${dropped} устаревших клеток памяти` });
  }

  /** единая точка выхода: заметка в сессию (чтобы основной мозг после возвращения читал факт), трассировка, автономия */
  #out(obj) {
    if (obj.did?.length) {
      const thoughts = this.thoughts.slice(-2).map((t) => t.text);
      const line = `вторичный интеллект (${obj.outcome}): ${obj.did.slice(-6).join('; ')}${thoughts.length ? ` | думал: ${thoughts.join(' / ')}` : ''}`;
      this.agent.session?.push?.('assistant', line);
      this.agent.trace?.push({ at: Date.now(), name: 'secondary', ok: Boolean(obj.done), code: obj.outcome, note: obj.reason ?? null });
      this.log(line);
    }
    this.#restore(this.agent);
    this.last = { ...obj };
    return { ...obj, risks: { max: this.stats.maxRisk, dodges: this.stats.dodges, reflexes: this.stats.reflexes, thoughts: this.thoughts.length }, holo: this.holo.report(), blueprint: BLUEPRINT_NAMES };
  }

  /** вернуть автономию в прежнее состояние (мозг ещё лег — не копаем без решения) */
  #restore(body) {
    if (body?.autonomy?.setEnabled && this.agent.brain?.online) body.autonomy.setEnabled(true);
    else if (body?.autonomy?.setEnabled && this.allowApproach === false) body.autonomy.setEnabled(false);
  }

  /** декомпозиция цели в очередь задач (craft/collect/smelt/build) по книге рецептов версии */
  plan(goal, observation) {
    const tasks = [];
    const text = String(goal ?? '');
    const wantCount = Number(/(\d+)/.exec(text)?.[1] ?? 1) || 1;
    const craftTarget = /(сделай|сваргани|крафти|собери из|craft|make|create|получи)/i.test(text);
    const itemName = resolveItemName(text.replace(/\d+/g, ''), this.recipes);

    const blueprint = BUILD_TRIGGER.find(([re]) => re.test(text))?.[1] ?? null;
    if (blueprint) {
      const at = observation?.feet ?? this.agent.bot?.state?.().feet ?? { x: 0, y: 64, z: 0 };
      const bp = this.holo.blueprint(blueprint, { at, size: blueprint === 'hut' ? 5 : 3 });
      tasks.push({ kind: 'build', item: blueprint, count: 1, status: 'open', blueprint, bp });
      for (const { item, count } of bp.need) {
        if (item === 'air') continue;
        tasks.push(this.recipes?.knows?.(item) && item !== 'air'
          ? { kind: 'craft', item, count, status: 'open', note: `для ${blueprint}` }
          : { kind: 'collect', item, count, status: 'open', seen: 0, note: `для ${blueprint}` });
      }
    }

    if (craftTarget && this.recipes?.knows?.(itemName)) {
      tasks.push({ kind: 'craft', item: itemName, count: wantCount, status: 'open' });
    } else if (!blueprint && itemName) {
      tasks.push({ kind: 'collect', item: itemName, count: wantCount, status: 'open', seen: 0 });
    }

    // разворачиваем крафт в дерево: сначала добыть/сделать ингредиенты
    const expanded = [];
    for (const t of tasks) expanded.push(...this.expand(t));
    return expanded.filter((t) => t.kind === 'build' || (t.item && String(t.item).trim()));
  }

  expand(task, depth = 0, seenSet = new Set()) {
    if (depth > 4 || !task.item || seenSet.has(task.item)) return [task];
    if (task.kind !== 'craft' && task.kind !== 'smelt') {
      // чтобы копать руду, нужен инструмент — планируем его заранее
      const toolTask = this.toolPrerequisite(task.item);
      return toolTask ? [...this.expand(toolTask, depth + 1, seenSet), task] : [task];
    }
    const inv = this.agent.bot.inventoryList?.() ?? [];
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
    const hz = this.hazards(obs);
    const sys = [
      `Ты — ${this.name}, вторичный интеллект faircraft. Основной мозг недоступен, ты доделываешь его задачу.`,
      `Правила мира: рич ${this.agent.rules?.reach?.block ?? 4.5} блока, летать/телепортироваться/копать сквозь стены нельзя.`,
      `Задача: ${goal}`, `Очередь: ${open.map((t) => `${t.kind}:${t.item}×${t.count}`).join(', ')}`,
      `Опасности: ${hz.list.length ? hz.list.map((h) => `${h.kind}${h.distance ? `@${h.distance.toFixed(1)}` : ''}`).join(', ') : 'нет'} (score ${hz.score.toFixed(1)}, рефлекс: ${hz.reflex.action})`,
      this.holo.renderPrompt({ levels: 2, span: 4 }),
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
    const hz = this.useHazards ? this.hazards(obs) : { list: [], score: 0 };
    const inv = this.agent.bot.inventoryList?.() ?? [];
    const have = (n) => inv.reduce((a, i) => a + (i.name === n ? i.count : 0), 0);

    // 0) стройка по голограмме: ставим то, для чего есть материал
    for (const task of tasks) {
      if (task.kind !== 'build' || task.status !== 'open') continue;
      const queue = task.queue ??= this.holo.buildQueue(task.bp, { inventory: inv, recipes: this.recipes });
      task.placed ??= new Set();
      task.fails ??= 0;
      // в собственной клетке (и над головой) блок не поставить — гейт прав, обходим
      const fs0 = this.agent.bot.state?.().feet ?? { x: 0, y: 0, z: 0 };
      const own = new Set([`${Math.floor(fs0.x)},${Math.floor(fs0.y)},${Math.floor(fs0.z)}`, `${Math.floor(fs0.x)},${Math.floor(fs0.y) + 1},${Math.floor(fs0.z)}`]);
      const left = queue.place.filter((q) => !task.placed.has(`${q.x},${q.y},${q.z}`) && !own.has(`${q.x},${q.y},${q.z}`));
      const done = this.holo.diff(task.bp, this.agent.bot.world);
      if (!left.length || done.progress >= 1) { task.status = 'done'; continue; }
      if (task.fails >= 4) { task.status = 'blocked'; task.note = 'стройка встала: нет материалов или место занято'; continue; }
      const target = left.find((q) => have(q.item) > 0 && !isAir(q.item)) ?? left.find((q) => !isAir(q.item));
      if (!target) { task.status = 'done'; continue; }
      if (have(target.item) <= 0) {
        this.missingMaterials(tasks, { args: [null, null, target.item] });
        task.fails++;
        continue;
      }
      return { name: 'place', args: [`${target.x},${target.y},${target.z}`, 'up', target.item], task, cell: target, via: 'planner' };
    }

    // 1) открытые задачи сортируем по ожидаемой пользе (value × близость × риск)
    const ranked = tasks
      .filter((t) => t.status === 'open' && t.kind !== 'build')
      .map((t) => ({ t, s: this.#score(t, obs, hz, have) }))
      .sort((a, b) => b.s - a.s);

    for (const { t: task } of ranked) {
      if (task.kind === 'collect') {
        if (have(task.item) >= (task.count ?? 1)) { task.status = 'done'; continue; }
        const pick = this.pickTarget(task, obs, hz);
        if (!pick) { task.status = 'blocked'; task.note = `не вижу ${task.item} в observation (без X-ray)`; continue; }
        if (pick.fromMemory && this.agent.tools?.modelMovement) {
          return { name: 'goto', args: [`${pick.block.x},${pick.block.y},${pick.block.z}`], task, via: 'planner', memory: true };
        }
        if (pick.fromMemory) {
          // ходить самой модели запрещено политикой: помним, что там было, но работу делает автономия/копка видимого
          this.holo.cells.get(`${pick.block.x},${pick.block.y},${pick.block.z}`)?.conf !== undefined
            && (this.holo.cells.get(`${pick.block.x},${pick.block.y},${pick.block.z}`).conf = 0.25);
          task.note = task.note ?? `${task.item} помнится в ${pick.block.x},${pick.block.y},${pick.block.z}, но ходить туда нельзя`;
          return null;
        }
        if (pick.tooFar) return { name: 'collect', args: [task.item, String(task.count ?? 1)], task, via: 'planner' };
        return { name: 'dig', args: [`${pick.block.x},${pick.block.y},${pick.block.z}`], task, via: 'planner' };
      }

      if (task.kind === 'craft' || task.kind === 'smelt') {
        const gap = this.recipes?.missing?.(task.item, inv);
        if (gap?.ok && !gap.empty) {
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

  /** lookahead: чем ценнее/ближе/безопаснее — тем выше приоритет задачи */
  #score(task, obs, hz, have) {
    if (have(task.item) >= (task.count ?? 1)) return -1;
    let s = 10;
    s += Math.min(60, (VALUE[task.item] ?? VALUE[`deepslate_${task.item}`] ?? (task.kind === 'craft' ? 30 : 8)) * 0.5);
    const pick = this.pickTarget(task, obs, hz);
    if (!pick) s -= 25;
    else {
      s += Math.max(0, 12 - (pick.dist ?? 10));
      if (pick.tooFar) s -= 4;
      if (pick.fromMemory) s -= 6;
      const risk = actionRisk({ name: 'dig', target: pick.block }, { world: this.agent.bot.world, state: this.agent.bot.state?.(), hazards: hz.list ?? [], lang: this.language });
      s -= risk.risk * 2;
    }
    const tool = this.toolPrerequisite(task.item);
    if (tool) s -= 8;
    for (const sub of [task]) if (sub.kind === 'craft' && !this.recipes?.knows?.(sub.item)) s -= 15;
    return s;
  }

  /** выбор блока из того, что реально видели (никакого X-ray): ближайший, ценный и безопасный */
  pickTarget(task, obs, hz = { list: [] }) {
    const blocks = obs?.visible_blocks ?? [];
    const held = this.agent.bot.state?.().heldItem ?? null;
    const reach = this.agent.rules?.reach?.block ?? 4.5;
    const variants = [task.item, `${task.item}_ore`, `deepslate_${task.item}`, `deepslate_${task.item}_ore`]
      .filter((v, i, a) => v && a.indexOf(v) === i);
    const risk = (b) => actionRisk({ name: 'dig', target: b }, { world: this.agent.bot.world, state: this.agent.bot.state?.(), hazards: hz.list ?? [], lang: this.language });
    const named = blocks
      .map((b) => ({ b, dist: Math.hypot(b.x + 0.5 - (obs.feet?.x ?? 0), b.y + 0.5 - (obs.feet?.y ?? 0), b.z + 0.5 - (obs.feet?.z ?? 0)) }))
      .filter(({ b }) => variants.some((v) => b.name === v || b.name.includes(v)));
    // сначала отсекаем то, что нас убьёт (копка над лавой, колонна с сосулькой над собой),
    // и только среди безопасного выбираем по дистанции — иначе «единственный вариант» = самоубийство
    const safe = named.filter(({ b }) => risk(b).risk < 7);
    if (!safe.length && named.length) {
      // «всё рядом опасно» — цель помечаем объяснением, но не тупиком:
      // руду нужно искать в другом месте, а не бросать задачу на первом риске
      task.note = `${task.item}: всё видимое копать опасно (${named[0] ? risk(named[0].b).why : ''})`;
    }
    const cand = safe.sort((a, b) => (a.dist + risk(a.b).risk * 2) - (b.dist + risk(b.b).risk * 2));
    if (!cand.length) {
      // помним, где видели руду раньше — это легально: мы там были и смотрели
      const remembered = this.holo.rememberedValuables({ names: variants }).filter((r) => r.conf >= 0.45);
      if (remembered.length) {
        const near = remembered.sort((a, b) => Math.hypot(a.pos.x - (obs.feet?.x ?? 0), a.pos.z - (obs.feet?.z ?? 0)) - Math.hypot(b.pos.x - (obs.feet?.x ?? 0), b.pos.z - (obs.feet?.z ?? 0)))[0];
        return { fromMemory: true, block: { ...near.pos, name: near.name }, dist: Math.hypot(near.pos.x - (obs.feet?.x ?? 0), near.pos.y - (obs.feet?.y ?? 0), near.pos.z - (obs.feet?.z ?? 0)) };
      }
      return null;
    }
    if (cand[0].dist > reach) return { tooFar: true, block: cand[0].b, dist: cand[0].dist };
    // если блок опасен, но других нет — не идём: цель помечается заблокированной с причиной
    if (!cand.length && named.length) return null;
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

  /** no_items при стройке → превращаем недостающий блок в задачу добычи/крафта */
  missingMaterials(tasks, move) {
    const item = move.args?.[4] ?? move.args?.[2];
    if (!item || tasks.some((t) => t.item === item && t.status === 'open')) return;
    const task = this.recipes?.knows?.(item)
      ? { kind: 'craft', item, count: 4, status: 'open', note: 'нет блока для стройки' }
      : { kind: 'collect', item, count: 4, status: 'open', seen: 0, note: 'нет блока для стройки' };
    const idx = tasks.findIndex((t) => t === move.task);
    tasks.splice(idx < 0 ? tasks.length : idx, 0, ...this.expand(task, 1, new Set()));
  }

  /** пересчёт статусов по актуальному инвентарю */
  recount(tasks, obs) {
    const inv = this.agent.bot.inventoryList?.() ?? [];
    for (const t of tasks) {
      if (t.status === 'done') continue;
      const have = inv.reduce((a, i) => a + (i.name === t.item ? i.count : 0), 0);
      if (t.kind === 'build') {
        const real = t.bp ? this.holo.diff(t.bp, this.agent.bot.world) : null;
        if (real && real.progress >= 1) t.status = 'done';
        continue;
      }
      if (have >= (t.count ?? 1)) t.status = 'done';
    }
    void obs;
  }

  report() {
    return {
      name: this.name, enabled: this.enabled, llm: this.brain ? 'второй мозг подключён' : 'нет (только планировщик)',
      language: this.language, hazards: this.useHazards, riskThreshold: this.riskThreshold,
      thinks: this.thoughts.length, lastThoughts: this.thoughts.slice(-3).map((t) => t.text),
      holo: this.holo.report(),
      runs: this.stats.runs, steps: this.stats.steps, plannerTurns: this.stats.plannerTurns,
      llmTurns: this.stats.llmTurns, blocked: this.stats.blocked, dodges: this.stats.dodges,
      built: this.stats.built, moved: this.stats.moved, ate: this.stats.ate, maxRisk: Number(this.stats.maxRisk.toFixed(1)),
      last: this.stats.actions.slice(-6),
    };
  }
}

function isAir(item) { return !item || item === 'air'; }

function countsOne(move) { return move.name === 'dig' || move.name === 'craft' || move.name === 'place'; }

function thinkKind(move, res) {
  if (!res?.ok) return move.name === 'dig' ? 'stuck' : 'think';
  if (move.name === 'craft') return 'craft';
  if (move.name === 'place') return 'build';
  if (move.name === 'dig') return 'mine';
  return 'think';
}
