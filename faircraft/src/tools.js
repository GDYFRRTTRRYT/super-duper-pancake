/**
 * Tools — язык действий агента (порт схемы mindcraft/src/agent/commands:
 * параметризованные `!команды` вместо генерации кода, плюс actions/skills из golemkit).
 *
 * Каждый tool проходит через FairPlayGate. Если действие незаконно, исполнитель
 * НЕ вызывается — возвращается обучаемый отказ, который попадает обратно в модель.
 */

import { key } from './fairness/world.js';

export function parseCommands(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('!')) continue;
    const parts = line.slice(1).split(/\s+/);
    const name = parts.shift();
    out.push({ name, args: parts, raw: line });
  }
  return out;
}

const need = (args, n, name) => {
  if (args.length < n) return { ok: false, reason: `команда !${name} ждёт ${n} аргументов, получено ${args.length}` };
  return { ok: true };
};
const pos = (a, i) => {
  const [x, y, z] = a[i].split(',').map(Number);
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? { x, y, z } : null;
};

export const CORE_TOOLS = [
  {
    name: 'scan', params: '<радиус?>', gate: null,
    help: 'осмотреться: в ответ будет только то, что реально видно (без X-ray)',
    run: async (ctx) => {
      const snap = ctx.perception.observe(ctx.bot.state());
      return { ok: true, observation: snap };
    },
  },
  {
    name: 'look', params: '<x,y,z>', gate: null,
    help: 'повернуть голову к клетке (в пределах видимости)',
    run: async (ctx, args) => {
      const p = pos(args, 0); if (!p) return { ok: false, reason: 'нет координат x,y,z' };
      ctx.bot.look(p);
      const snap = ctx.perception.observe(ctx.bot.state());
      return { ok: true, observation: { turnedTo: p, visibleBlocks: snap.blocks.length } };
    },
  },
  {
    name: 'dig', params: '<x,y,z>', gate: 'dig',
    help: 'сломать блок. Легально только: в пределах 4.5 блока от глаз, с открытой гранью, с прямой видимостью, с приседом если встать нельзя, и не быстрее минимального времени копки',
    run: async (ctx, args) => {
      const p = pos(args, 0); if (!p) return { ok: false, reason: 'нет координат x,y,z' };
      const st = ctx.bot.state();
      const verdict = ctx.gate.checkDig({ target: p, item: st.heldItem });
      if (!verdict.ok) return { ok: false, ...verdict };
      ctx.gate.noteDigStart({ target: p, item: st.heldItem });
      ctx.bot.swingArm();
      const res = await ctx.bot.digBlock(p);
      const done = ctx.gate.checkDigCompletion({ target: p, elapsedMs: res.ms ?? null });
      ctx.gate.noteDigEnd({ target: p });
      if (!res.ok) return { ok: false, code: res.code, reason: res.reason };
      if (!done.ok) return { ok: false, ...done, removed: true };
      return { ok: true, observation: { removed: p, ms: res.ms, face: verdict.face, drops: res.drops, minMs: verdict.minMs } };
    },
  },
  {
    name: 'place', params: '<x,y,z> <face> <item>', gate: 'place',
    help: 'поставить блок с указанной грани',
    run: async (ctx, args) => {
      const small = need(args, 2, 'place'); if (!small.ok) return small;
      const p = pos(args, 0); if (!p) return { ok: false, reason: 'нет координат x,y,z' };
      const face = args[1] ?? 'up';
      const st = ctx.bot.state();
      const verdict = ctx.gate.checkPlace({ target: p, face, item: args[2] ?? st.heldItem });
      if (!verdict.ok) return { ok: false, ...verdict };
      const res = await ctx.bot.placeBlock(p, face, args[2] ?? st.heldItem);
      return res.ok ? { ok: true, observation: { placed: p, face } } : { ok: false, ...res };
    },
  },
  {
    name: 'goto', params: '<x,y,z>', gate: 'move',
    help: 'дойти пешком (pathfinder). Никаких телепортов',
    run: async (ctx, args) => {
      const p = pos(args, 0); if (!p) return { ok: false, reason: 'нет координат x,y,z' };
      const verdict = ctx.gate.checkMove({ to: p, mode: 'walk' });
      if (!verdict.ok) return { ok: false, ...verdict };
      const res = await ctx.bot.goto(p);
      return res.ok ? { ok: true, observation: { arrived: ctx.bot.state().feet, steps: res.steps } } : { ok: false, code: 'no_path', reason: res.reason };
    },
  },
  {
    name: 'crouch', params: '<on|off>', gate: null,
    help: 'присесть/встать. Обязательно, если над головой блок',
    run: async (ctx, args) => {
      const on = (args[0] ?? 'on') !== 'off';
      ctx.bot.setSneaking(on);
      return { ok: true, observation: { sneaking: on, eyeHeight: ctx.bot.state().eyeHeight } };
    },
  },
  {
    name: 'collect', params: '<item> <count>', gate: 'dig',
    help: 'собрать N блоков указанного типа: сам выбирает видимые блоки, проверяет дистанцию и присед',
    run: async (ctx, args) => {
      const what = args[0]; const count = Number(args[1] ?? 1);
      if (!what) return { ok: false, reason: 'нужно имя блока' };
      const got = await ctx.bot.collectVisible(what, count, { gate: ctx.gate, perception: ctx.perception });
      return got.collected > 0
        ? { ok: true, observation: got }
        : { ok: false, code: 'nothing_visible', reason: `${what}: ни одного видимого блока (помни: сквозь камень не видно)`, hint: 'подойди/посмотри, либо ищи на поверхности' };
    },
  },
  {
    name: 'craft', params: '<item> <count>', gate: null,
    help: 'скрафтить из инвентаря',
    run: async (ctx, args) => {
      const res = await ctx.bot.craft(args[0], Number(args[1] ?? 1));
      return res.ok ? { ok: true, observation: res } : { ok: false, code: 'cannot_craft', reason: res.reason };
    },
  },
  {
    name: 'attack', params: '<x,y,z>', gate: 'attack',
    help: 'ударить сущность (лимит 3.0 блока)',
    run: async (ctx, args) => {
      const e = ctx.bot.entities.find((x) => key(x.x, x.y, x.z) === args[0]) ?? { x: Number(args[0]), y: Number(args[1]), z: Number(args[2]) };
      const verdict = ctx.gate.checkAttack({ entity: e });
      if (!verdict.ok) return { ok: false, ...verdict };
      const res = await ctx.bot.attack(e);
      return { ok: res.ok, observation: res };
    },
  },
  {
    name: 'say', params: '<текст…>', gate: 'command',
    help: 'сказать в чат (одинаковые строки не повторяются)',
    run: async (ctx, args) => {
      const text = args.join(' ');
      const verdict = ctx.gate.checkCommand({ command: text });
      if (!verdict.ok) return { ok: false, ...verdict };
      return { ok: true, delivered: ctx.guard ? ctx.guard.say(text) : ctx.bot.chat(text) };
    },
  },
  {
    name: 'remember', params: '<lesson…>', gate: null,
    help: 'записать урок в общую базу знаний',
    run: async (ctx, args) => ctx.kb.addLesson({ what: args.join(' '), tags: ['self'] }),
  },
  {
    name: 'status', params: '', gate: null,
    help: 'инвентарь, здоровье, голод, позиция, статистика гейта',
    run: async (ctx) => ({
      ok: true,
      observation: { ...ctx.bot.state(), inventory: ctx.bot.inventoryList?.() ?? [], gate: ctx.gate.summary() },
    }),
  },
];

export class ToolRegistry {
  constructor(tools = CORE_TOOLS) {
    this.tools = new Map(tools.map((t) => [t.name, t]));
    this.byAlias = new Map();
    const alias = {
      break: 'dig', destroy: 'dig', mine: 'dig',
      walk: 'goto', move: 'goto',
      sneak: 'crouch', shift: 'crouch',
      inventory: 'status',
    };
    for (const [a, t] of Object.entries(alias)) this.byAlias.set(a, t);
  }
  resolve(name) { return this.tools.get(name) ?? this.tools.get(this.byAlias.get(name)); }
  describe() {
    return [...this.tools.values()].map((t) => `!${t.name} ${t.params} — ${t.help}`).join('\n');
  }
}
