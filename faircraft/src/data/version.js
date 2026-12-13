/**
 * Игровые данные под ЛЮБУЮ версию Minecraft Java — включая новые номера (26.x)
 * и пререлизы (26.4-rc-1, 26.4 pre 3, 26.4-snapshot-10, 26w14a).
 *
 * Важный нюанс, о котором легко споткнуться: minecraft-data **объявляет** версию в
 * versions.json раньше, чем выкладывает для неё датасет (blocks/items/recipes).
 * На 2026-12-13 так выглядит 26.2/26.3/26.4 и все их rc/pre/snapshot: в списке они есть,
 * `md('26.4')` возвращает null, а папки с данными нет. Поэтому мы разрешаем версию
 * по спискам «объявлено» и «есть данные» РАЗДЕЛЬНО и всегда пишем, что именно выбрали.
 *
 * Различия версий влияют и на честность: рич в 1.8 и в 1.20.5+ считается по-разному,
 * поэтому гейт получает правила конкретной версии, а не одну константу.
 */

import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { VANILLA } from '../fairness/rules.js';

const REACH_BY_VERSION = [
  { min: [1, 20, 5], reach: { block: 4.5, entity: 3.0 }, note: 'атрибуты player/block_interaction_range и player/entity_interaction_range' },
  { min: [1, 9, 0], reach: { block: 4.5, entity: 3.0 }, note: '1.9+: melee 3.0, блок 4.5' },
  { min: [1, 8, 0], reach: { block: 5.0, entity: 3.6 }, note: '1.8: клиент разрешал ~5 блоков до блока и ~3.6 до сущности' },
  { min: [1, 0, 0], reach: { block: 5.0, entity: 3.6 }, note: 'до 1.8 — как в 1.8' },
];

const PRE_KINDS = { rc: 'rc', pre: 'pre', pr: 'pre', snapshot: 'snapshot', snap: 'snapshot', s: 'snapshot' };

/**
 * '26.4-rc-1' | '26.4 rc1' | '26.4 pre 3' | '26.4-snapshot-10' | '26w14a' | 'b1.8.1' | 'Майнкрафт 1.20.4'
 * → { parts:[major,minor,patch], pre:{kind,n}|null, week:nn|null, base:'26.4' }
 */
export function parseVersion(input) {
  const raw = String(input ?? '').replace(/^minecraft:/, '').trim();
  // сначала срезаем хвост пререлиза, иначе «26.4-rc1» читается как патч 1
  const preMatch = /[-._ ](rc|pre|pr|snapshot|snap)[-._ ]?(\d+)/i.exec(raw);
  const core = raw
    .replace(/[-._ ](rc|pre|pr|snapshot|snap)[-._ ]?\d+/ig, '')
    .replace(/(\d{2,4})w(\d{1,2})[a-z]/ig, '$1.$2');
  const nums = core.match(/\d+/g)?.map(Number) ?? [];
  if (!nums.length) return { raw, major: null, parts: [], canonical: raw, pre: null, base: raw };

  // недельные снапшоты вида 26w14a / 1.20.2 25w31a
  const week = /(\d{2})w(\d{1,2})[a-z]/i.exec(raw);

  const [a = 1, b = 0, c = 0] = nums;
  const parts = [a, b, c];

  const pre = preMatch ? { kind: PRE_KINDS[preMatch[1].toLowerCase()] ?? 'pre', n: Number(preMatch[2]) } : null;
  // '26.4.1-rc-1' — патч 1 тоже часть пререлиза: base для поиска = старший номер без хвоста
  const base = `${a}.${b}`;

  return {
    raw,
    major: base,
    parts,
    canonical: `${a}.${b}.${c}${pre ? `-${pre.kind}${pre.n}` : ''}`,
    base,
    pre: pre ?? (week ? { kind: 'snapshot', n: Number(week[2]) } : null),
    week: week ? Number(week[2]) : null,
    beta: /^\s*[ab]/i.test(raw) || /^pre-?/i.test(raw),
  };
}

const cmp = (v, other) => {
  const parts = Array.isArray(v) ? v : v.parts;
  for (let i = 0; i < 3; i++) {
    const d = (parts[i] ?? 0) - (other[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

/** Правила честности для версии (можно переопределить своим overrides). */
export function rulesFor(version, overrides = {}) {
  const v = typeof version === 'string' || Array.isArray(version) ? parseVersion(version) : version;
  const match = REACH_BY_VERSION.find((r) => cmp(v.parts, r.min) >= 0) ?? REACH_BY_VERSION.at(-1);
  return {
    ...VANILLA,
    reach: { ...match.reach, ...(overrides.reach ?? {}) },
    version: {
      canonical: v.canonical, requested: v.raw ?? null,
      prerelease: v.pre ? `${v.pre.kind}${v.pre.n}` : null,
      note: match.note, source: overrides.reach ? 'overrides' : 'table',
    },
    player: { ...VANILLA.player, ...(overrides.player ?? {}) },
  };
}

/* ------------------------------- датасет ---------------------------------- */

const DATA_CACHE = new Map();
let VERSIONS_CACHE = null;

/** версия самого пакета — чтобы в отказе было видно, на каком датасете мы стоим */
function requireMdPkg() {
  return createRequire(import.meta.url)('minecraft-data/package.json');
}

function requireMd() {
  try {
    const mod = createRequire(import.meta.url)('minecraft-data');
    return mod?.default ?? mod;
  } catch { return null; }
}

/** папка minecraft-data/minecraft-data/data/pc (путь выводим из самого пакета) */
function dataRoot() {
  try {
    const main = createRequire(import.meta.url).resolve('minecraft-data');
    return join(dirname(main), 'minecraft-data', 'data', 'pc');
  } catch { return null; }
}

/**
 * { declared: все версии из versions.json (новые первыми),
 *   withData: из них те, для которых реально лежит датасет (blocks.json) }
 * Именно withData — источник истины для nearest(): объявить версию и иметь её данные, это разные события.
 */
export function versionLists() {
  if (VERSIONS_CACHE) return VERSIONS_CACHE;
  const md = requireMd();
  if (!md) return (VERSIONS_CACHE = { declared: [], withData: [], reason: 'minecraft-data не установлен' });
  const declared = (md.versions?.pc ?? []).map((x) => x.minecraftVersion).filter(Boolean);
  const root = dataRoot();
  let dirs = new Set();
  try {
    dirs = new Set(readdirSync(root).filter((d) => existsSync(join(root, d, 'blocks.json'))));
  } catch { /* пакет без данных (редкая сборка) — полагаемся только на declared */ }
  const withData = (declared.length ? declared : [...dirs]).filter((v) => dirs.has(v) || !root);
  // канонический индекс: игрок пишет «26.4.1 rc 1», а в списке — «26.4.1-rc-1»
  const byCanonical = new Map();
  for (const v of declared) {
    const c = parseVersion(v).canonical;
    if (!byCanonical.has(c)) byCanonical.set(c, v);
  }
  return (VERSIONS_CACHE = {
    declared,
    withData: withData.length ? withData : declared,
    newest: withData[0] ?? declared[0] ?? null,
    byCanonical,
    root,
  });
}

/** сколько версий объявлено и сколько реально имеет данные */
export function knownVersions() { return versionLists().declared; }
export function dataVersions() { return versionLists().withData; }

/**
 * Подтягиваем данные версии. @returns {{ok:boolean, requested:string, resolved:string, declared:boolean, hasData:boolean, versionsNote:string|null, ...}}
 */
export function loadData(version) {
  const v = typeof version === 'string' ? version : version?.canonical;
  const wanted = !v || v === 'latest' || v === 'auto' ? 'latest' : v;
  if (DATA_CACHE.has(wanted)) return DATA_CACHE.get(wanted);

  const md = requireMd();
  if (!md) return { ok: false, reason: 'minecraft-data не установлен (npm i minecraft-data)' };

  const { declared, withData, newest, byCanonical } = versionLists();
  const parsed = parseVersion(wanted);
  const isLatest = wanted === 'latest';
  // совпадение и по точной строке, и по нормализованной («26.4.1 rc 1» == «26.4.1-rc-1»)
  const declaredName = !isLatest ? (declared.includes(wanted) ? wanted : (byCanonical.get(parsed.canonical) ?? null)) : null;
  const declaredHit = Boolean(declaredName);
  const hasData = !isLatest && (withData.includes(wanted) || withData.includes(declaredName));

  let chosen = wanted;
  if (isLatest) chosen = newest ?? '1.21.6';
  else if (!hasData) chosen = nearest(wanted, withData.length ? withData : declared);

  let data = null;
  try { data = md(chosen); } catch { /* вернём ошибку ниже */ }
  if (!data && declaredName) { try { data = md(declaredName); chosen = declaredName; } catch { /* ok */ } }
  if (!data) {
    // последняя попытка: вдруг nearest не угадал, а md знает версию сам
    try { data = md(wanted); chosen = wanted; } catch { /* ok */ }
  }
  if (!data) return { ok: false, reason: `minecraft-data не имеет данных ни для ${wanted}, ни для ближайшей ${chosen}`, declared: declaredHit, tried: chosen };

  const mdVersion = (() => { try { return requireMdPkg().version ?? null; } catch { return null; } })();
  const newerThanDataset = !isLatest && cmp(parsed.parts, parseVersion(newest ?? '1.21.6').parts) > 0;
  let note = null;
  if (isLatest) note = `взят самый свежий доступный датасет: ${chosen}`;
  else if (chosen !== wanted) {
    note = declaredHit
      ? `${declaredName === wanted ? wanted : `${wanted} (= ${declaredName})`} в списке версий есть, но отдельного датасета (blocks/items/recipes) в minecraft-data${mdVersion ? ` ${mdVersion}` : ''} для неё ещё нет — правила и рецепты берём из ${chosen}${newerThanDataset ? ' (как только данные выложат, обновлённый пакет подхватит её сам)' : ''}`
      : `точной версии ${wanted} нет в списке — берём ближайшую с данными: ${chosen}`;
  }

  const out = {
    ok: true,
    requested: isLatest ? `latest → ${chosen}` : wanted,
    declaredAs: declaredName,
    resolved: chosen,
    declared: declaredHit || isLatest,
    hasData,
    newerThanDataset,
    minecraftDataVersion: mdVersion,
    newestWithData: newest,
    protocol: data.version?.version ?? null,
    protocolId: data.version?.minecraftVersion ?? null,
    availableVersions: declared,
    versionsWithData: withData,
    parsed: { base: parsed.base, parts: parsed.parts, pre: parsed.pre, week: parsed.week },
    blocks: toObject(data.blocksByName ?? data.blocks, 'name'),
    items: toObject(data.itemsByName ?? data.items, 'name'),
    foods: toObject(data.foodsByName ?? data.foods, 'name'),
    // minecraft-data отдаёт recipes как { <itemId результата>: [ {inShape:[[itemId…]], result:{id,count}} ] }
    recipesByResultId: data.recipes ?? {},
    itemsById: new Map(Object.values(toObject(data.items, 'name')).map((i) => [i.id, i.name])),
    recipes: Array.isArray(data.recipes) ? data.recipes : [],
    versionsNote: note,
  };
  DATA_CACHE.set(wanted, out);
  return out;
}

/**
 * Ближайшая версия с данными. Взвешенное расстояние по major/minor/patch;
 * пререлиз (rc/pre/snapshot) считается чуть дальше релиза того же номера,
 * чтобы «26.4-rc-1» сначала пробовал 26.4/26.3, а не прыгал через минор.
 */
export function nearest(v, list) {
  const target = typeof v === 'string' ? parseVersion(v) : v;
  if (!target.parts?.length) return list[0] ?? null;
  let best = null; let bestScore = Infinity;
  for (const candidate of list) {
    const c = parseVersion(candidate);
    if (!c.parts?.length) continue;
    let score = Math.abs(c.parts[0] - target.parts[0]) * 10000
      + Math.abs(c.parts[1] - target.parts[1]) * 100
      + Math.abs((c.parts[2] ?? 0) - (target.parts[2] ?? 0));
    if (Boolean(c.pre) !== Boolean(target.pre)) score += 8;
    if (c.week != null || target.week != null) {
      // недельные снапшоты сравниваем по их же логике: год+неделя
      score += Math.abs((c.parts[1] ?? 0) - (target.parts[1] ?? 0)) * 4;
    }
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
