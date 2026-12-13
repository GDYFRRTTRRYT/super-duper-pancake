/**
 * Игровые данные под ЛЮБУЮ версию Minecraft Java.
 *
 * Источник — minecraft-data (73 папки версий + снапшоты + 26.x). Если пакета нет
 * или версии в списке нет, берётся ближайшая доступная (для реальной игры поверх
 * такой версии нужен viaproxy — как это делает Mindcraft в services/viaproxy).
 *
 * Различия между версиями важны не только для протокола, но и для честности:
 * рич и удар в 1.8 и в 1.20.5+ считаются по-разному, поэтому гейт получает
 * правила конкретной версии, а не одну константу на всё.
 */

import { createRequire } from 'node:module';
import { VANILLA } from '../fairness/rules.js';

const REACH_BY_VERSION = [
  { min: [1, 20, 5], reach: { block: 4.5, entity: 3.0 }, note: 'атрибуты player/block_interaction_range и player/entity_interaction_range' },
  { min: [1, 9, 0], reach: { block: 4.5, entity: 3.0 }, note: '1.9+: melee 3.0, блок 4.5' },
  { min: [1, 8, 0], reach: { block: 5.0, entity: 3.6 }, note: '1.8: клиент разрешал ~5 блоков до блока и ~3.6 до сущности' },
  { min: [1, 0, 0], reach: { block: 5.0, entity: 3.6 }, note: 'до 1.8 — как в 1.8' },
];

/** @param {string|number[]} input например '1.21.6', '1.8.9', '26.1', 'b1.8.1' */
export function parseVersion(input) {
  const raw = String(input ?? '').replace(/^minecraft:/, '').trim();
  const nums = raw.match(/\d+/g)?.map(Number) ?? [];
  if (!nums.length) return { raw, major: null, parts: [], canonical: raw };
  const [a = 1, b = 0, c = 0] = nums;
  return { raw, major: `${a}.${b}`, parts: [a, b, c], canonical: `${a}.${b}.${c}` };
}

const cmp = (v, other) => {
  for (let i = 0; i < 3; i++) {
    const d = (v.parts[i] ?? 0) - (other[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

/** Правила честности для версии (можно переопределить своим overrides). */
export function rulesFor(version, overrides = {}) {
  const v = typeof version === 'string' || Array.isArray(version) ? parseVersion(version) : version;
  const match = REACH_BY_VERSION.find((r) => cmp(v, r.min) >= 0) ?? REACH_BY_VERSION.at(-1);
  return {
    ...VANILLA,
    reach: { ...match.reach, ...(overrides.reach ?? {}) },
    version: { canonical: v.canonical, note: match.note, source: overrides.reach ? 'overrides' : 'table' },
    player: { ...VANILLA.player, ...(overrides.player ?? {}) },
  };
}

/** Подтягиваем minecraft-data, если он установлен (обычно приходит с mineflayer). */
const DATA_CACHE = new Map();

export function loadData(version) {
  const v = typeof version === 'string' ? version : version?.canonical;
  const wanted = (!v || v === 'latest' || v === 'auto') ? 'latest' : v;
  if (DATA_CACHE.has(wanted)) return DATA_CACHE.get(wanted);
  let md = null;
  try {
    md = require0('minecraft-data');
  } catch { return { ok: false, reason: 'minecraft-data не установлен (npm i minecraft-data)' }; }
  if (!md) return { ok: false, reason: 'minecraft-data не найден' };

  const known = md.versions?.pc?.map?.((x) => x.minecraftVersion) ?? [];
  const list = Array.isArray(known) ? known : [];
  let chosen = wanted;
  if (wanted === 'latest') {
    chosen = md.versionLatest?.pc ?? list.at(-1) ?? '1.21.6';
  } else if (list.length && !list.includes(wanted)) {
    chosen = nearest(wanted, list);
  }

  let data = null;
  try { data = md(chosen ?? v); } catch { /* ниже вернём ошибку */ }
  if (!data) return { ok: false, reason: `minecraft-data не знает версию ${v}` };

  const blocksByName = toObject(data.blocksByName ?? data.blocks, 'name');
  const out = {
    ok: true,
    requested: v ?? wanted,
    requested: v,
    resolved: chosen ?? v,
    protocol: data.version?.version ?? null,
    availableVersions: list,
    blocks: blocksByName,
    items: toObject(data.itemsByName ?? data.items, 'name'),
    foods: toObject(data.foodsByName ?? data.foods, 'name'),
    // minecraft-data отдаёт recipes как { <itemId результата>: [ {inShape:[[itemId...]], result:{id,count}} ] }
    recipesByResultId: data.recipes ?? {},
    itemsById: new Map(Object.values(toObject(data.items, 'name')).map((i) => [i.id, i.name])),
    recipes: Array.isArray(data.recipes) ? data.recipes : [],
    versionsNote: chosen && chosen !== v && v ? `данных точно для ${v} нет, используем ${chosen}` : null,
  };
  DATA_CACHE.set(wanted, out);
  return out;
}

/** сколько версий реально доступно в датасете — для отчётов и !version */
export function knownVersions() {
  const md = require0('minecraft-data');
  return md?.versions?.pc?.map?.((x) => x.minecraftVersion) ?? [];
}

function require0(name) {
  try {
    const req = createRequire(import.meta.url);
    const mod = req(name);
    return mod?.default ?? mod;
  } catch { return null; }
}

/** @param {string} v @param {string[]} list @returns {string} ближайшая известная версия */
export function nearest(v, list) {
  const target = parseVersion(v);
  let best = null; let bestScore = Infinity;
  for (const candidate of list) {
    const c = parseVersion(candidate);
    if (!c.major) continue;
    const score = Math.abs(c.parts[0] - target.parts[0]) * 100 + Math.abs(c.parts[1] - target.parts[1]) * 10 + Math.abs((c.parts[2] ?? 0) - (target.parts[2] ?? 0));
    if (score < bestScore) { bestScore = score; best = candidate; }
  }
  return best;
}

function toObject(source, key) {
  if (!source) return {};
  const values = Array.isArray(source) ? source : Object.values(source);
  const out = {};
  for (const item of values) {
    const name = item?.[key] ?? item?.name;
    if (name) out[name] = item;
  }
  return out;
}

/** Твёрдость/diggable по реальной версии — чтобы гейт не жил на моей выборке из 60 блоков. */
export function hardnessOf(data, name) {
  const b = data?.blocks?.[String(name).replace(/^minecraft:/, '')];
  return b && Number.isFinite(b.hardness) ? b.hardness : null;
}
export function diggable(data, name) {
  const b = data?.blocks?.[String(name).replace(/^minecraft:/, '')];
  return b ? b.diggable !== false : true;
}
