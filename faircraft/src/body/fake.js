/**
 * FakeBot — headless-воплощение тела: тот же контракт, что даёт mineflayer,
 * но поверх SimpleWorld и виртуальных часов. Нужен чтобы гейт, аудит физики
 * и цикл агента проверялись тестами без запущенного Minecraft.
 */

import { SimpleWorld, key, headBlocked, eyePos, fits } from '../fairness/world.js';
import { VANILLA, minDigTicks, HARDNESS } from '../fairness/rules.js';

const EAT_MS = 1200;
/** пищевая ценность, приблизительно ванильная */
const FOOD_VALUE = {
  cooked_beef: 8, beef: 3, bread: 5, apple: 4, golden_apple: 4, cooked_porkchop: 8,
  carrot: 3, baked_potato: 6, cooked_chicken: 6, melon_slice: 2, cooked_mutton: 6,
};

export class FakeClock {
  constructor(t0 = 0) { this.t = t0; }
  now = () => this.t;
  advance(ms) { this.t += ms; return this.t; }
  async sleep(ms) { this.t += ms; return undefined; }
}

/** @param {{world:SimpleWorld, feet?:{x,y,z}, inventory?:Array, heldItem?:string, clock?:FakeClock, rules?:object, cheats?:object}} opts */
export function createFakeBot(opts = {}) {
  const {
    world = new SimpleWorld(),
    feet = { x: 0.5, y: 1, z: 0.5 },
    inventory = [],
    heldItem = null,
    clock = new FakeClock(),
    rules = VANILLA,
    /** что из читов «пытается» делать тело (для тестов детекции) */
    cheats = {},
  } = opts;

  const st = {
    feet: { ...feet },
    sneaking: false,
    onGround: true,
    heldItem,
    openScreen: null,
    health: 20,
    food: 20,
    dimension: 'overworld',
  };
  const inv = new Map(inventory.map((i) => [i.name, i.count]));
  const events = [];
  const bot = {
    world,
    clock,
    rules,
    cheats,
    entities: [],
    chatLog: [],
    swings: 0,
    actions: [],

    state() {
      return {
        feet: { ...st.feet },
        sneaking: st.sneaking,
        onGround: st.onGround,
        eyeHeight: st.sneaking ? rules.player.eyeSneaking : rules.player.eyeStanding,
        eye: eyePos(st.feet, st.sneaking),
        heldItem: st.heldItem,
        openScreen: st.openScreen,
        health: st.health,
        food: st.food,
        dimension: st.dimension,
        headBlocked: headBlocked(world, st.feet),
      };
    },

    set(patch) { Object.assign(st, patch); return bot; },
    give(name, count = 1) { inv.set(name, (inv.get(name) ?? 0) + count); return bot; },
    hold(name) { st.heldItem = name; return bot; },
    openWindow(kind) { st.openScreen = kind; return bot; },
    look(target) { events.push({ type: 'look', target }); return bot; },
    swingArm() { bot.swings++; return bot; },
    setSneaking(on) { st.sneaking = Boolean(on); events.push({ type: 'sneak', on: st.sneaking }); return bot; },

    chat(text) { bot.chatLog.push(String(text)); return true; },

    inventoryList() { return [...inv.entries()].map(([name, count]) => ({ name, count })); },
    count(name) { return inv.get(name) ?? 0; },

    async goto(target) {
      const from = { ...st.feet };
      const dist = Math.hypot(target.x - from.x, target.y - from.y, target.z - from.z);
      if (bot.cheats.teleport) {
        if (dist > rules.motion.teleportJump) { events.push({ type: 'illegal_teleport', dist }); return { ok: false, code: 'teleport', reason: 'телепорт запрещён' }; }
        st.feet = { x: target.x, y: target.y, z: target.z };
        return { ok: true, steps: 1 };
      }
      const steps = Math.max(1, Math.ceil(dist));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        st.feet = {
          x: from.x + (target.x - from.x) * t,
          y: from.y + (target.y - from.y) * t,
          z: from.z + (target.z - from.z) * t,
        };
        clock.advance(50);
        bot.entities.length && events.push({ type: 'tick', feet: { ...st.feet } });
      }
      bot.actions.push({ type: 'goto', to: { ...st.feet }, steps });
      return { ok: true, steps };
    },

    /**
     * «Сломать блок» с имитацией таймингов.
     * cheats.instant=true — эмулирует instabreak-чит, чтобы проверить, что гейт это ловит.
     */
    async digBlock(target) {
      const block = world.get(target.x, target.y, target.z);
      if (!block.solid) return { ok: false, code: 'no_block', reason: `в ${key(target.x, target.y, target.z)} нет блока` };
      const need = minDigTicks({ block: block.name, item: st.heldItem, customHardness: block.hardness ?? HARDNESS[block.name] });
      if (!Number.isFinite(need)) return { ok: false, code: 'unbreakable', reason: `${block.name} не ломается в выживании` };

      const legalMs = need * rules.tickMs;
      const spent = bot.cheats.instant ? Math.min(30, legalMs * 0.2) : legalMs + 120;
      clock.advance(spent);
      world.set(target.x, target.y, target.z, null);
      const drop = correctTool(st.heldItem, block.name) ? block.name : null;
      if (drop) bot.give(drop, 1);
      bot.actions.push({ type: 'dig', target: { ...target }, ms: spent, legalMs });
      return { ok: true, ms: spent, legalMs, drops: drop ? 1 : 0 };
    },

    async placeBlock(target, face, item) {
      if (!item) return { ok: false, code: 'not_your_hand', reason: 'нечем ставить' };
      if ((inv.get(item) ?? 0) <= 0) return { ok: false, code: 'no_items', reason: `нет ${item} в инвентаре` };
      world.set(target.x, target.y, target.z, { name: item, solid: true });
      inv.set(item, inv.get(item) - 1);
      bot.actions.push({ type: 'place', target: { ...target }, item });
      return { ok: true };
    },

    /**
     * Съесть. Еда уходит из инвентаря, сытость растёт, действие стоит времени —
     * «бессмертия по кнопке» тут нет, и мозги обязаны сами решать, когда есть.
     */
    async eat(item) {
      const have = inv.get(item) ?? 0;
      if (have <= 0) return { ok: false, code: 'no_items', reason: `нет ${item}` };
      const value = FOOD_VALUE[item] ?? 4;
      clock.advance(EAT_MS);
      inv.set(item, have - 1);
      st.food = Math.min(20, st.food + value);
      if (st.food >= 18) st.health = Math.min(20, st.health + 1);
      bot.actions.push({ type: 'eat', item, ms: EAT_MS, food: st.food, health: st.health });
      return { ok: true, food: st.food, health: st.health };
    },

    /** книга рецептов версии от createStack — тогда крафт реальный, а не на четырёх строках */
    recipes: null,
    attachRecipes(book) { bot.recipes = book; return bot; },

    async craft(item, count = 1) {
      const want = Number(count) || 1;
      const book = bot.recipes;
      if (book?.knows?.(item)) {
        const gap = book.missing(item, bot.inventoryList());
        const recipe = gap.recipe ?? book.recipesFor(item)[0];
        const needs = Object.entries(recipe.needs ?? {});
        for (const [needName, n] of needs) if ((inv.get(needName) ?? 0) < n) return { ok: false, reason: `нужно ${n}×${needName}, есть ${inv.get(needName) ?? 0}` };
        for (const [needName, n] of needs) inv.set(needName, (inv.get(needName) ?? 0) - n);
        const got = want * (recipe.count || 1);
        bot.give(item, got);
        return { ok: true, crafted: item, count: got, via: recipe.where, used: Object.fromEntries(needs) };
      }
      // книга рецептов подключена → старые 4 строки не в праве противоречить данным версии
      if (book) return { ok: false, reason: `нет рецепта ${item} в данных версии ${book.version}`, fix: `!recipe ${item} / !plan ${item}` };
      const recipes = { planks: [['oak_log', 1]], stick: [['planks', 2]], crafting_table: [['planks', 4]], wooden_pickaxe: [['planks', 3], ['stick', 2]] };
      const r = recipes[item];
      if (!r) return { ok: false, reason: 'книга рецептов не подключена (attachRecipes), тело знает только базу' };
      for (const [need, n] of r) if ((inv.get(need) ?? 0) < n) return { ok: false, reason: `нужно ${n}×${need}, есть ${inv.get(need) ?? 0}` };
      for (const [need, n] of r) inv.set(need, inv.get(need) - n);
      bot.give(item, want);
      return { ok: true, crafted: item, count: want };
    },

    async attack(entity) { bot.actions.push({ type: 'attack', entity }); return { ok: true, damage: 1 }; },

    /** сбор N видимых блоков: каждая копка проходит тот же гейт, что и !dig */
    async collectVisible(itemName, count, { gate, perception, allowApproach = true, riskCheck = null } = {}) {
      let collected = 0; const blocked = [];
      const want = Number(count) || 1;
      for (let attempt = 0; attempt < 40 && collected < want; attempt++) {
        // поза живая: гейт должен знать, где тело стоит СЕЙЧАС, иначе дистанция считается от прошлого кадра
        const pose = bot.state();
        gate?.setState?.(pose);
        perception.observe(pose);
        const isBad = (b) => {
          if (!riskCheck) return false;
          const r = riskCheck(b);
          return Boolean(r && (r.risk ?? r) >= 7);
        };
        const candidates = [...perception.visible.values()]
          .filter((b) => b.name === itemName || b.name.includes(itemName))
          .filter((b) => !isBad(b))
          .map((b) => ({ ...b, d: Math.hypot(b.x + 0.5 - pose.feet.x, b.y + 0.5 - pose.feet.y, b.z + 0.5 - pose.feet.z) }))
          .sort((a, b) => a.d - b.d);
        if (!candidates.length) {
          const risky = [...perception.visible.values()].filter((b) => (b.name === itemName || b.name.includes(itemName)) && isBad(b));
          if (risky.length) { blocked.push({ pos: key(risky[0].x, risky[0].y, risky[0].z), code: 'too_dangerous', reason: riskCheck(risky[0]).why ?? 'копать опасно' }); break; }
          break;
        }
        const t = candidates[0];
        const v = gate.checkDig({ target: t, item: st.heldItem });
        if (!v.ok) {
          blocked.push({ pos: key(t.x, t.y, t.z), code: v.code, reason: v.reason });
          // если можно починить позой — делаем это легально
          if (v.code === 'must_crouch') { bot.setSneaking(true); gate?.setState?.(bot.state()); continue; }
          if (v.code === 'out_of_reach') {
            if (!allowApproach) { blocked.push({ pos: key(t.x, t.y, t.z), code: 'approach_disabled', reason: 'ходить за блоками запрещено политикой' }); break; }
            // встать РЯДОМ с блоком, а не внутрь него: в теле игрока не должно быть твёрдой клетки
            const stand = nearbyStand(world, st.feet, t);
            if (!stand) { blocked.push({ pos: key(t.x, t.y, t.z), code: 'no_path', reason: 'нельзя встать рядом, чтобы копать' }); break; }
            await bot.goto(stand); gate?.setState?.(bot.state()); continue;
          }
          break;
        }
        gate.noteDigStart({ target: t, item: st.heldItem });
        bot.swingArm();
        const res = await bot.digBlock(t);
        gate.noteDigEnd({ target: t });
        if (res.ok) collected++;
        else blocked.push({ pos: key(t.x, t.y, t.z), code: res.code, reason: res.reason });
      }
      return { collected, blocked, item: itemName };
    },

    events,
  };
  return bot;
}

/** ближайшая свободная клетка рядом с целью, откуда блок достижим (≤4 блока от глаз) */
export function nearbyStand(world, feet, t, reach = 4.0) {
  const from = { x: feet.x, z: feet.z };
  const cands = [];
  for (const dx of [-1, 0, 1]) for (const dz of [-1, 0, 1]) {
    if (!dx && !dz) continue;
    const x = t.x + 0.5 + dx; const z = t.z + 0.5 + dz;
    const d = Math.hypot(x - from.x, z - from.z);
    cands.push({ x, y: t.y, z, d, toward: Math.hypot(x - (t.x + 0.5), z - (t.z + 0.5)) });
  }
  cands.sort((a, b) => a.toward - b.toward || a.d - b.d);
  for (const c of cands) {
    if (Math.hypot(c.x - (t.x + 0.5), c.y + 1.62 - (t.y + 0.5), c.z - (t.z + 0.5)) > reach) continue;
    if (!fits(world, { x: c.x, y: c.y, z: c.z }, false) && !fits(world, { x: c.x, y: c.y, z: c.z }, true)) continue;
    return { x: c.x, y: c.y, z: c.z };
  }
  return null;
}

function correctTool(item, block) {
  if (!item) return /^(dirt|grass_block|sand|gravel|clay|snow.*)$/.test(block);
  const kind = /pickaxe/.test(item) ? 'stone|ore|deepslate|obsidian|coal|iron|gold|diamond|redstone|lapis|emerald|copper|glowstone' :
    /axe/.test(item) ? 'log|planks|wood|stem|crafting_table|ladder|chest' :
      /shovel/.test(item) ? 'dirt|grass_block|sand|gravel|clay|snow' : '';
  return kind ? new RegExp(kind).test(block) : false;
}
