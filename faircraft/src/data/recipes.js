/**
 * Рецепты: полная таблица версии + планировщик «чтобы сделать X, нужно Y».
 *
 * Данные — из minecraft-data для конкретной версии (829+ рецептов для 1.21.6,
 * свой формат `{ <itemId результата>: [ { inShape: [[itemId…] …], result } ] }`).
 * Если пакета нет или версия неизвестна — встроенная база нужных рецептов,
 * чтобы планировщик работал и офлайн. Оба набора объединяются, данные версии приоритетны.
 */

import { loadData } from './version.js';

/** Мини-база-страховка (всегда подмешивается). */
export const BUILTIN_RECIPES = [
  { result: 'oak_planks', count: 4, needs: { oak_log: 1 }, where: 'any' },
  { result: 'spruce_planks', count: 4, needs: { spruce_log: 1 }, where: 'any' },
  { result: 'birch_planks', count: 4, needs: { birch_log: 1 }, where: 'any' },
  { result: 'jungle_planks', count: 4, needs: { jungle_log: 1 }, where: 'any' },
  { result: 'acacia_planks', count: 4, needs: { acacia_log: 1 }, where: 'any' },
  { result: 'dark_oak_planks', count: 4, needs: { dark_oak_log: 1 }, where: 'any' },
  { result: 'mangrove_planks', count: 4, needs: { mangrove_log: 1 }, where: 'any' },
  { result: 'cherry_planks', count: 4, needs: { cherry_log: 1 }, where: 'any' },
  { result: 'crimson_planks', count: 4, needs: { crimson_log: 1 }, where: 'any' },
  { result: 'warped_planks', count: 4, needs: { warped_log: 1 }, where: 'any' },
  { result: 'bamboo_planks', count: 4, needs: { bamboo_log: 1 }, where: 'any' },
  { result: 'pale_oak_planks', count: 4, needs: { pale_oak_log: 1 }, where: 'any' },
  { result: 'stick', count: 4, needs: { oak_planks: 2 }, where: 'any' },
  { result: 'crafting_table', count: 1, needs: { oak_planks: 4 }, where: 'any' },
  { result: 'wooden_pickaxe', count: 1, needs: { oak_planks: 3, stick: 2 }, where: 'table' },
  { result: 'wooden_axe', count: 1, needs: { oak_planks: 3, stick: 2 }, where: 'table' },
  { result: 'wooden_shovel', count: 1, needs: { oak_planks: 1, stick: 2 }, where: 'table' },
  { result: 'wooden_sword', count: 1, needs: { oak_planks: 2, stick: 1 }, where: 'table' },
  { result: 'stone_pickaxe', count: 1, needs: { cobblestone: 3, stick: 2 }, where: 'table' },
  { result: 'stone_axe', count: 1, needs: { cobblestone: 3, stick: 2 }, where: 'table' },
  { result: 'stone_shovel', count: 1, needs: { cobblestone: 1, stick: 2 }, where: 'table' },
  { result: 'stone_sword', count: 1, needs: { cobblestone: 2, stick: 1 }, where: 'table' },
  { result: 'furnace', count: 1, needs: { cobblestone: 8 }, where: 'table' },
  { result: 'chest', count: 1, needs: { oak_planks: 8 }, where: 'table' },
  { result: 'torch', count: 4, needs: { stick: 1, coal: 1 }, where: 'table' },
  { result: 'charcoal', count: 1, needs: { oak_log: 1 }, where: 'furnace' },
  { result: 'coal', count: 1, needs: { coal_ore: 1 }, where: 'furnace' },
  { result: 'iron_ingot', count: 1, needs: { iron_ore: 1 }, where: 'furnace' },
  { result: 'gold_ingot', count: 1, needs: { gold_ore: 1 }, where: 'furnace' },
  { result: 'cooked_beef', count: 1, needs: { beef: 1 }, where: 'furnace' },
  { result: 'bread', count: 1, needs: { wheat: 3 }, where: 'table' },
  { result: 'iron_pickaxe', count: 1, needs: { iron_ingot: 3, stick: 2 }, where: 'table' },
  { result: 'iron_axe', count: 1, needs: { iron_ingot: 3, stick: 2 }, where: 'table' },
  { result: 'iron_sword', count: 1, needs: { iron_ingot: 2, stick: 1 }, where: 'table' },
  { result: 'iron_shovel', count: 1, needs: { iron_ingot: 1, stick: 2 }, where: 'table' },
  { result: 'bucket', count: 1, needs: { iron_ingot: 3 }, where: 'table' },
  { result: 'shears', count: 1, needs: { iron_ingot: 2 }, where: 'table' },
  { result: 'shield', count: 1, needs: { oak_planks: 6, iron_ingot: 1 }, where: 'table' },
  { result: 'ladder', count: 3, needs: { stick: 7 }, where: 'table' },
  { result: 'diamond_pickaxe', count: 1, needs: { diamond: 3, stick: 2 }, where: 'table' },
  { result: 'diamond_sword', count: 1, needs: { diamond: 2, stick: 1 }, where: 'table' },
  { result: 'diamond_block', count: 1, needs: { diamond: 9 }, where: 'table' },
  { result: 'flint_and_steel', count: 1, needs: { iron_ingot: 1, flint: 1 }, where: 'any' },
  { result: 'blaze_powder', count: 2, needs: { blaze_rod: 1 }, where: 'any' },
  { result: 'ender_eye', count: 1, needs: { ender_pearl: 1, blaze_powder: 1 }, where: 'any' },
];

/** «обычность» ингредиента: 0 = ходовое, больше = экзотика. Нужна, чтобы план не начинался с вишнёвых досок */
const WOOD_RANK = { oak: 0, spruce: 1, birch: 1, jungle: 2, acacia: 2, dark_oak: 2, mangrove: 3, pale_oak: 4, cherry: 4, crimson: 4, warped: 4, bamboo: 4 };
const NEED_RANK = [
  ['cobblestone', 0], ['deepslate', 1], ['stone', 0], ['planks', 1], ['log', 1], ['stick', 0],
  ['iron', 1], ['coal', 1], ['copper', 2], ['gold', 3], ['crafting', 1], ['furnace', 1],
  ['glass', 2], ['netherite', 6], ['nether_', 5], ['end_', 5], ['echo', 7], ['dragon', 7], ['shulker', 6],
];

function commonness(name) {
  const n = String(name);
  const wood = /^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|pale_oak|cherry|crimson|warped|bamboo)_/.exec(n);
  if (wood) return WOOD_RANK[wood[1]];
  let best = 3;
  for (const [needle, rank] of NEED_RANK) if (n.includes(needle)) best = Math.min(best, rank);
  return best;
}

/** стоимость рецепта: сколько не хватает + штраф за экзотические ингредиенты */
function recipeCost(r, have) {
  let short = 0; let rank = 0;
  for (const [name, count] of Object.entries(r.needs)) {
    short += Math.max(0, count - (have[name] ?? 0));
    rank += commonness(name);
  }
  return { short, rank: rank / Object.keys(r.needs).length };
}

/** то, что модель регулярно путает вместо реальных id */
const SYNONYMS = {
  workbench: 'crafting_table', bench: 'crafting_table', crafting_bench: 'crafting_table',
  steel: 'iron_ingot', iron_bar: 'iron_ingot', gold_bar: 'gold_ingot',
  wooden: 'oak_planks', lumber: 'oak_log', timber: 'oak_log',
  torches: 'torch', blocks: 'cobblestone', cobble: 'cobblestone', deepslate_diamond: 'deepslate_diamond_ore',
};

/**
 * Кузнечная ковка: minecraft-data не кладёт smithing_transform в recipes.json.
 * Состав зависит от версии — шаблон (template) появился только в 1.20.
 */
function smithingRecipes(itemNames) {
  if (!itemNames.has('netherite_ingot')) return [];
  const withTemplate = itemNames.has('netherite_upgrade_smithing_template');
  const out = [];
  for (const part of ['pickaxe', 'sword', 'axe', 'shovel', 'hoe', 'helmet', 'chestplate', 'leggings', 'boots']) {
    const base = `diamond_${part}`;
    const result = `netherite_${part}`;
    if (!itemNames.has(result) || !itemNames.has(base)) continue;
    out.push({
      result, count: 1, where: 'smithing',
      needs: { [base]: 1, netherite_ingot: 1, ...(withTemplate ? { netherite_upgrade_smithing_template: 1 } : {}) },
    });
  }
  return out;
}

const WHERE_LABEL = {
  any: 'крафт в сетке персонажа (2×2)',
  table: 'крафт на верстаке (3×3)',
  furnace: 'плавка в печи (нужно топливо)',
  smithing: 'ковка на smithing table (нужен шаблон)',
};

export class RecipeBook {
  /** @param {{version?:string, data?:object, recipes?:Array, extra?:Array}} opts */
  constructor({ version = '1.21.6', data = null, recipes = null, extra = [] } = {}) {
    this.version = version;
    this.loadError = null;
    const loaded = data ?? loadData(version);
    this.dataOk = Boolean(loaded?.ok);
    const itemNames = new Set(Object.keys(loaded?.items ?? {}));
    // страховочные рецепты полезны только там, где они существуют: «oak_planks» в 1.8.9 —
    // не предмет, а незеритовая ковка в 1.16 не требует шаблона. Фильтруем по датасету версии.
    const builtin = BUILTIN_RECIPES
      .filter((r) => !this.dataOk || (itemNames.has(r.result) && Object.keys(r.needs).every((n) => itemNames.has(n))))
      .concat(smithingRecipes(itemNames));
    const fromData = recipes ?? this.#fromData(loaded);
    const raw = [...fromData, ...normalize(builtin)];
    this.byResult = new Map();
    const all = [...raw, ...normalize(extra.map(normalizeOne))].filter(Boolean);
    for (const r of all) {
      if (!r?.result || !r.needs) continue;
      if (!this.byResult.has(r.result)) this.byResult.set(r.result, []);
      this.byResult.get(r.result).push(r);
    }
    this.count = all.length;
    this.fromDataCount = fromData.length;
    // имена предметов версии: чтобы «planks» в 1.21 давало подсказку, а не тихий провал
    this.itemNames = new Set([...this.byResult.keys(), ...itemNames, ...builtin.map((r) => r.result)]);
    this.builtinCount = builtin.length;
    this.smithingCount = builtin.length - builtin.filter((r) => BUILTIN_RECIPES.includes(r)).length;
    this.droppedBuiltin = BUILTIN_RECIPES.length - (builtin.length - this.smithingCount);
    this.source = fromData.length ? `minecraft-data (${fromData.length}) + builtin (${builtin.length})` : `builtin (${builtin.length})`;
  }

  #fromData(loaded) {
    if (!loaded?.ok) { this.loadError = loaded?.reason ?? 'нет данных версии'; return []; }
    const byId = loaded.itemsById instanceof Map
      ? loaded.itemsById
      : new Map(Object.values(loaded.items ?? {}).map((i) => [i.id, i.name]));
    const out = [];
    for (const [key, variants] of Object.entries(loaded.recipesByResultId ?? {})) {
      const list = Array.isArray(variants) ? variants : [variants];
      for (const r of list) {
        const n = this.#one(r, byId, Number(key));
        if (n) out.push(n);
      }
    }
    return out;
  }

  /** один рецепт → { result, count, needs:{item:count}, where } */
  #one(r, byId, resultId = null) {
    const nameOf = (id) => (typeof id === 'string' ? id.replace(/^minecraft:/, '') : byId.get(id) ?? null);
    const resultName = r.result?.name ?? nameOf(r.result?.id) ?? (resultId != null ? nameOf(resultId) : null);
    if (!resultName || resultName === 'air') return null;

    const needs = {};
    const add = (name, n = 1) => { if (name && name !== resultName) needs[name] = (needs[name] ?? 0) + n; };

    for (const row of (r.inShape ?? [])) {
      for (const cell of (Array.isArray(row) ? row : [row])) {
        if (cell == null) continue;
        if (typeof cell === 'object') {
          for (const alt of (cell.alternatives ?? cell.with ?? [])) add(nameOf(alt?.id ?? alt), 1);
          if (cell.id != null) add(nameOf(cell.id), cell.count ?? 1);
          continue;
        }
        add(nameOf(cell), 1);
      }
    }
    for (const ing of (r.ingredients ?? [])) {
      if (ing == null) continue;
      if (typeof ing === 'string') { add(ing, 1); continue; }
      const name = ing.name ?? nameOf(ing.id ?? ing.item);
      if (name) add(name, ing.count ?? 1);
      for (const alt of (ing.with ?? ing.anyId ?? [])) add(alt?.name ?? nameOf(alt?.id ?? alt), ing.count ?? 1);
    }
    if (!Object.keys(needs).length) return null;

    const wide = (r.inShape ?? []).some((row) => (row?.length ?? 0) > 2) || (r.width ?? 0) > 2;
    const cooked = r.cooktime != null || r.inferItem != null;
    return {
      result: resultName,
      count: r.result?.count || 1,
      needs,
      where: cooked ? 'furnace' : (r.inShape ? (wide ? 'table' : 'any') : (r.base || r.addition ? 'smithing' : 'any')),
    };
  }

  static clean(name) { return String(name ?? '').toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_').trim(); }
  recipesFor(item) { return this.byResult.get(RecipeBook.clean(item)) ?? []; }
  /** предмет существует в этой версии? (важно: «planks» в 1.13+ — не предмет) */
  isItem(name) { return this.itemNames.has(RecipeBook.clean(name)); }
  /** ближайшее реальное имя: planks → oak_planks, workbench → crafting_table */
  nearestName(q, k = 3) {
    const name = RecipeBook.clean(q);
    if (!name || this.isItem(name)) return [];
    const syn = SYNONYMS[name];
    if (syn && this.isItem(syn)) return [syn, ...this.#similar(name, k - 1)];
    return this.#similar(name, k);
  }

  #similar(name, k = 3) {
    const scores = [];
    for (const cand of this.itemNames) {
      let score = 0;
      if (cand === name) score = 100;
      else if (cand.endsWith('_' + name) || cand.startsWith(name + '_')) score = 8;
      else if (cand.includes(name)) score = 5;
      if (score) scores.push({ cand, score: score + (cand.includes('oak_') ? 1 : 0) });
    }
    return scores.sort((a, b) => b.score - a.score || a.cand.localeCompare(b.cand)).slice(0, k).map((x) => x.cand);
  }
  /** есть ли вообще рецепт у предмета этой версии */
  craftableInThisVersion(name) { const n = RecipeBook.clean(name); return this.knows(n) ? { ok: true } : { ok: false, item: this.isItem(n), suggest: this.nearestName(n) }; }
  knows(item) { return this.recipesFor(item).length > 0; }
  list() { return [...this.byResult.keys()].sort(); }

  /** что можно скрафтить прямо сейчас из инвентаря */
  craftable(inventory) {
    const have = asCounts(inventory);
    return this.list().filter((name) => this.recipesFor(name).some((r) => Object.entries(r.needs).every(([i, n]) => (have[i] ?? 0) >= n)));
  }

  /** чего не хватает для одного крафта (по самому дешёвому рецепту) */
  missing(item, inventory) {
    const have = asCounts(inventory);
    const options = this.recipesFor(item);
    if (!options.length) return { ok: false, reason: `нет рецепта ${item} для версии ${this.version}` };
    let best = null;
    for (const r of options) {
      const miss = Object.entries(r.needs)
        .map(([name, n]) => ({ name, need: n, have: have[name] ?? 0, short: Math.max(0, n - (have[name] ?? 0)) }))
        .filter((x) => x.short > 0);
      const short = miss.reduce((a, m) => a + m.short, 0);
      const { rank } = recipeCost(r, have);
      if (!best || short < best.short || (short === best.short && rank < best.rank)) best = { short, rank, recipe: r, miss };
    }
    const { short: _s, rank: _r, ...rest } = best;
    return { ok: true, ...rest, score: best.short, empty: best.miss.length === 0 };
  }

  /** дерево «что добыть/что скрафтить», чтобы получить предмет */
  plan(item, { inventory = {}, depth = 4, path = new Set() } = {}) {
    const have = asCounts(inventory);
    const keyName = String(item).replace(/^minecraft:/, '');
    if ((have[keyName] ?? 0) > 0) return { item: keyName, status: 'have', count: have[keyName], steps: [] };
    if (path.has(keyName) || depth <= 0) return { item: keyName, status: 'cycle', steps: [] };
    const options = this.recipesFor(keyName);
    if (!options.length) return { item: keyName, status: 'gather', steps: [], note: 'добывать из мира' };
    // рецепты вида «diamond ← diamond_block» бесполезны, когда diamond_block тоже нужно добывать:
    // такие варианты отбрасываем, и предмет честно помечается как «добывать из мира»
    const selfRef = (r) => Object.keys(r.needs).some((n) => n !== keyName && (have[n] ?? 0) === 0 && n.includes(keyName));
    const usable = options.filter((r) => !selfRef(r));
    if (!usable.length) return { item: keyName, status: 'gather', steps: [], note: 'обратный крафт из блока не план — добыть из мира' };
    const best = usable
      .map((r) => ({ r, ...recipeCost(r, have) }))
      .sort((a, b) => (a.short - b.short) || (a.rank - b.rank))[0];
    const steps = [];
    for (const [name, count] of Object.entries(best.r.needs)) {
      steps.push({ name, count, ...this.plan(name, { inventory: have, depth: depth - 1, path: new Set([...path, keyName]) }) });
    }
    return { item: keyName, status: 'craft', via: best.r.where, needs: best.r.needs, steps };
  }

  /** человекочитаемый план для промпта/чата */
  explain(item, inventory) {
    const tree = this.plan(item, { inventory });
    const lines = [];
    const walk = (node, pad = '') => {
      if (node.status === 'have') { lines.push(`${pad}✔ ${node.item} ×${node.count} — уже есть`); return; }
      if (node.status === 'gather') { lines.push(`${pad}⛏ ${node.item} — добыть из мира`); return; }
      if (node.status === 'cycle') { lines.push(`${pad}↻ ${node.item} — цикл, обрываем`); return; }
      lines.push(`${pad}🔨 ${node.item} — ${WHERE_LABEL[node.via] ?? node.via}: ${Object.entries(node.needs).map(([n, c]) => `${n}×${c}`).join(', ')}`);
      for (const s of node.steps ?? []) walk(s, pad + '  ');
    };
    walk(tree);
    return lines.join('\n');
  }

  stats() {
    return { version: this.version, recipes: this.count, fromData: this.fromDataCount, builtin: this.builtinCount, smithingAdded: this.smithingCount, notInThisVersion: this.droppedBuiltin, uniqueResults: this.byResult.size, source: this.source, loadError: this.loadError };
  }
}

function normalize(list) {
  if (!Array.isArray(list)) return [];
  return list.map((r) => (r && r.needs ? r : normalizeOne(r))).filter(Boolean);
}

function normalizeOne(r) {
  if (!r || !r.result || !r.needs) return null;
  return { result: String(r.result).replace(/^minecraft:/, ''), count: r.count ?? 1, needs: r.needs, where: r.where ?? 'any' };
}

function asCounts(inventory) {
  if (!inventory) return {};
  const out = {};
  const put = (name, n) => { const k = String(name).replace(/^minecraft:/, ''); out[k] = (out[k] ?? 0) + n; };
  if (Array.isArray(inventory)) { for (const it of inventory) if (it?.name) put(it.name, it.count ?? 1); return out; }
  for (const [k, v] of Object.entries(inventory)) put(k, typeof v === 'number' ? v : (v?.count ?? 1));
  return out;
}
