/**
 * Модель опасностей и рефлексы уклонения — то, что делает «второй ИИ» не планировщиком
 * рецептов, а телом, которое выживает без мозга.
 *
 * Всё считается по реальному наблюдению (voxel-мир + сущности), никаких «сканирований
 * сквозь блоки»: источник данных — тот же perception, что видит модель. Каждая опасность
 * даёт не только вердикт «опасно», но и конкретный уворот (куда встать, что поставить,
 * когда бежать), и все увороты проходят через тот же FairPlayGate.
 */

import { key, sampleBlock } from '../fairness/world.js';

export const HOSTILE = new Set([
  'zombie', 'husk', 'drowned', 'skeleton', 'stray', 'bogged', 'creeper', 'spider', 'cave_spider',
  'enderman', 'witch', 'slime', 'magma_cube', 'phantom', 'pillager', 'vindicator', 'evoker', 'ravager',
  'vex', 'blaze', 'ghast', 'wither_skeleton', 'pig_zombie', 'zombified_piglin', 'hoglin', 'zoglin',
  'warden', 'breeze', 'silverfish', 'endermite',
]);
/** пассивные, но бьют в ответ / взрываются рядом */
export const NEUTRAL = new Set(['piglin', 'piglin_brute', 'wolf', 'bee', 'iron_golem', 'llama', 'goat', 'polar_bear', 'dolphin']);
/** блоки-угрозы: падают, жгут, топят, колют */
export const HAZARD_BLOCK = {
  pointed_dripstone: 'icicle', icicle: 'icicle', dripstone_block: 'icicle_ancestor',
  lava: 'lava', flowing_lava: 'lava',
  water: 'water', flowing_water: 'water',
  sand: 'falling_block', red_sand: 'falling_block', gravel: 'falling_block',
  powder_snow: 'powder_snow',
  campfire: 'fire', fire: 'fire', soul_fire: 'fire', soul_campfire: 'fire',
  magma_block: 'fire', netherrack: null,
  cactus: 'puncture', sweet_berry_bush: 'puncture', wither_rose: 'withering',
  cobweb: 'slow', scaffolding: null,
};
const SOLID_FALL_PROTECT = new Set(['obsidian', 'bedrock', 'netherite_block', 'water']);

/**
 * Что висит над головой: сосульки/дripstone падают при касании и наносят урон по высоте
 * падения (в ваниле 1 урон за блок после 2). Считаем колонку вверх от глаз.
 * @returns {{kind:'icicle', blocks:[{pos,type,dist}], maxDamage:number, timeToImpactMs:number|null, lateralEscape:number}}
 */
export function icicleThreat(world, feet, { maxHeight = 24 } = {}) {
  const found = [];
  const x = Math.floor(feet.x); const z = Math.floor(feet.z);
  for (let dy = 1; dy <= maxHeight; dy++) {
    const y = Math.floor(feet.y) + dy;
    const b = sampleBlock(world, x, y, z);
    if (!b) continue;
    const kind = HAZARD_BLOCK[b.name];
    if (kind === 'icicle' || kind === 'icicle_ancestor') found.push({ pos: { x, y, z }, type: b.name, dist: dy - 0.5 });
    else if (b.solid) break; // перекрыто: сосулька не упадёт
  }
  if (!found.length) return null;
  const top = Math.max(...found.map((f) => f.dist));
  return {
    kind: 'icicle',
    blocks: found,
    // ваниля: 1 ❤ урона за блок падения после 2-го; 0.5 с на рост скорости
    maxDamage: Math.max(1, Math.round(top - 1)),
    fallTicks: Math.max(2, Math.round(top * 2)),
    timeToImpactMs: Math.round(top * 50 + 100),
    lateralEscape: 1.5,
    advice: 'отойди в сторону на ≥1.5 блока (не вдоль колонны) и не бей её, стоя под ней',
  };
}

/** Лава: считаем поток (уровень ниже/соседи) и «крышку» над ней — копать блок над лавой нельзя. */
export function lavaThreat(world, feet, { radius = 4 } = {}) {
  const out = [];
  const x0 = Math.floor(feet.x); const y0 = Math.floor(feet.y); const z0 = Math.floor(feet.z);
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dz = -radius; dz <= radius; dz++) {
        const b = sampleBlock(world, x0 + dx, y0 + dy, z0 + dz);
        if (!b || HAZARD_BLOCK[b.name] !== 'lava') continue;
        const dist = Math.hypot(dx, dy, dz);
        out.push({ pos: { x: x0 + dx, y: y0 + dy, z: z0 + dz }, dist, burnMs: Math.round(300 + dist * 120), aboveIsCover: isCoverAbove(world, x0 + dx, y0 + dy, z0 + dz) });
      }
    }
  }
  if (!out.length) return null;
  out.sort((a, b) => a.dist - b.dist);
  const near = out[0];
  return {
    kind: 'lava', sources: out.slice(0, 8), nearest: near.pos, distance: near.dist,
    // 1 ❤/полсекунды на контакте
    damagePerSecondMs: 500,
    safeDistance: 2.5,
    mustNot: near.dist < 2.5 ? ['копать блок над/рядом с лавой', 'стоять на блоке с уровнем воды ниже'] : [],
    advice: near.dist < 2.5 ? 'обойти по твёрдому, при необходимости залить/закрыть камнем' : 'держать 2.5 блока запаса, копать в стороне',
  };
}
function isCoverAbove(world, x, y, z) {
  const up = sampleBlock(world, x, y + 1, z);
  return Boolean(up && up.name !== 'air' && up.solid);
}

/** Падение: есть ли под ногами дыра и чем она кончается (void/высота). */
export function fallThreat(world, feet, { maxDepth = 32 } = {}) {
  const x = Math.floor(feet.x); const z = Math.floor(feet.z);
  let drop = 0;
  for (let dy = 1; dy <= maxDepth; dy++) {
    const b = sampleBlock(world, x, Math.floor(feet.y) - dy, z);
    if (b && b.solid) break;
    drop = dy;
  }
  if (drop < 4) return null;
  const bottom = sampleBlock(world, x, Math.floor(feet.y) - drop - 1, z);
  const lethal = drop >= 23 || !bottom;
  return {
    kind: 'fall', depth: drop, bottom: bottom?.name ?? 'void', lethal,
    damage: lethal ? 20 : Math.max(0, Math.round(drop - 3)),
    advice: lethal ? 'не идти: нужен мост/ступени или вода снизу' : 'спрыгнуть можно, но лучше лесенкой',
    mitigation: ['water_bucket', 'slime_block', 'hay_block', 'powder_snow', 'end_pearl_нет_это_чит'],
  };
}

/** Удушье/затопление/сыпуха: блок над головой, вода в клетке, песок гравитацией сверху. */
export function cellThreats(world, feet) {
  const x = Math.floor(feet.x); const y = Math.floor(feet.y); const z = Math.floor(feet.z);
  const at = (dx, dy, dz) => sampleBlock(world, x + dx, y + dy, z + dz);
  const head = at(0, 1, 0); const body = at(0, 0, 0); const aboveHead = at(0, 2, 0);
  const out = [];
  if (head && HAZARD_BLOCK[head.name] === 'water') out.push({ kind: 'drowning', part: 'head', pos: { x, y: y + 1, z }, advice: 'выйти из воды или встать на блок' });
  if (body && body.solid && HAZARD_BLOCK[body.name] !== 'powder_snow') out.push({ kind: 'suffocation', pos: { x, y, z }, advice: 'нельзя входить в блок' });
  if (body && HAZARD_BLOCK[body.name] === 'powder_snow') out.push({ kind: 'freeze', pos: { x, y, z }, advice: 'надеть кожаные ботинки или выйти' });
  if (head && HAZARD_BLOCK[head.name] === 'puncture') out.push({ kind: 'puncture', pos: { x, y: y + 1, z }, advice: 'обойти: колючки дерут при касании' });
  const falling = aboveHead && HAZARD_BLOCK[aboveHead.name] === 'falling_block';
  if (falling) out.push({ kind: 'falling_block', pos: { x, y: y + 2, z }, advice: 'сыпучий блок над головой: обвалит, уйти в сторону' });
  return out;
}

/** Мобы: дистанция, число, тон (крипер = отойти, скелет = укрытие, сталкер = не смотреть). */
export function mobThreat(entities, feet, { radius = 16 } = {}) {
  const list = (entities ?? []).map((e) => {
    const name = e.name ?? e.kind ?? e.type ?? '';
    if (!HOSTILE.has(name) && !NEUTRAL.has(name)) return null;
    const dist = Math.hypot((e.position?.x ?? e.x ?? 0) - feet.x, (e.position?.y ?? e.y ?? 0) - feet.y, (e.position?.z ?? e.z ?? 0) - feet.z);
    if (dist > radius) return null;
    const hostile = HOSTILE.has(name);
    const dmg = { creeper: 12, ravager: 12, warden: 16, blaze: 6, ghast: 8, enderman: 7, skeleton: 3, stray: 3, cave_spider: 4, spider: 3, zombie: 3, husk: 3, drowned: 3, phantom: 3, vindicator: 8, evoker: 6, hoglin: 7, breeze: 6 }[name] ?? 2;
    return {
      kind: 'mob', name, dist, hostile, hp: e.health ?? e.hp ?? null, id: e.id ?? e.uuid ?? null,
      damage: hostile ? dmg : 0,
      tactic: name === 'creeper' ? 'retreat_fast' : name === 'skeleton' || name === 'stray' || name === 'pillager' ? 'cover_line_of_sight'
        : name === 'enderman' ? 'do_not_look' : name === 'warden' ? 'sneak_away' : name === 'ghast' ? 'block_or_run'
          : hostile ? (dmg >= 6 ? 'kite_and_hit' : 'hit') : 'ignore',
    };
  }).filter(Boolean).sort((a, b) => a.dist - b.dist);
  if (!list.length) return null;
  const nearest = list[0];
  return {
    kind: 'mob_group', mobs: list, nearest, distance: nearest.dist,
    dangerScore: list.reduce((s, m) => s + (m.hostile ? m.damage / Math.max(1, m.dist) : 0), 0),
    advice: nearest.tactic === 'retreat_fast' ? 'крипер в 3 блоках — бежать и ставить блок между собой'
      : nearest.tactic === 'cover_line_of_sight' ? 'стрелок: закрыть линию огня камнем/землёй'
        : nearest.tactic === 'sneak_away' ? 'варден: присесть и отходить тихо, не бить'
          : nearest.hostile ? 'бой или укрытие' : 'не трогать',
  };
}

/** Ночь/темнота: нужна ли подсветка (мобы спавнятся в темноте). */
export function darknessThreat({ time = null, skyLight = null, hasTorch = 0 } = {}) {
  const night = typeof time === 'number' && (time > 12500 || time < 23000);
  const dark = typeof skyLight === 'number' && skyLight <= 5;
  if (!night && !dark) return null;
  return { kind: 'darkness', night, skyLight, advice: hasTorch > 0 ? 'поставить факел под ноги' : 'нет факелов: копать stone → craft torch (coal+stick) или переждать в норе' };
}

/**
 * Общая сводка опасностей вокруг тела.
 * @returns {{score:number, list:object[], worst:object|null, reflex:{action:string, args?:any, why:string}}}
 */

/* ── тексты подсказок ──────────────────────────────────────────────── */
/** Канон русский; остальные языки берут английский (fallback — исходная строка). */
const HINT_EN = {
  'отойди в сторону на ≥1.5 блока (не вдоль колонны) и не бей её, стоя под ней': 'step aside ≥1.5 blocks (not along the column) and never mine it while standing under it',
  'копать блок над/рядом с лавой': 'mining a block above/next to lava',
  'стоять на блоке с уровнем воды ниже': 'standing on a block with water level below',
  'обойти по твёрдому, при необходимости залить/закрыть камнем': 'go around on solid ground; cap it with stone if needed',
  'держать 2.5 блока запаса, копать в стороне': 'keep 2.5 blocks of clearance, mine from the side',
  'не идти: нужен мост/ступени или вода снизу': "don't go: you need a bridge/steps or water below",
  'спрыгнуть можно, но лучше лесенкой': 'a drop is survivable, but stairs are better',
  'выйти из воды или встать на блок': 'leave the water or stand on a block',
  'нельзя входить в блок': 'you cannot enter that block',
  'надеть кожаные ботинки или выйти': 'put on leather boots or get out',
  'обойти: колючки дерут при касании': 'go around: thorns hurt on contact',
  'сыпучий блок над головой: обвалит, уйти в сторону': 'falling block overhead: it will collapse, step aside',
  'крипер в 3 блоках — бежать и ставить блок между собой': 'creeper within 3 blocks — run and place a block between you',
  'стрелок: закрыть линию огня камнем/землёй': 'archer: block the line of fire with stone/dirt',
  'варден: присесть и отходить тихо, не бить': 'warden: sneak away quietly, do not hit it',
  'бой или укрытие': 'fight or take cover',
  'не трогать': 'leave it alone',
  'поставить факел под ноги': 'place a torch at your feet',
  'нет факелов: копать stone → craft torch (coal+stick) или переждать в норе': 'no torches: mine stone → craft torch (coal+stick) or wait out in a burrow',
  'чисто': 'clear',
  'лава далеко': 'lava is far',
  'в этой клетке блок — копать, не входить': 'this cell holds a block: dig it, do not walk in',
  'варден идёт на звук': 'warden hunts by sound',
  '—': '—',
  'копать колонну с сосулькой над собой': 'mining a column with an icicle above you',
  'копать блок вплотную к лаве или над ней': 'mining a block right next to or above lava',
  'копать рядом с лавой': 'mining next to lava',
  'ход через лавовое поле': 'path across a lava field',
};
const HINT_PATTERNS = [
  [/^сосулька в ([\d.]+) блока\(ах\) над головой, урон до ([\d.]+)❤$/, 'icicle {1} block(s) overhead, up to {2}❤'],
  [/^лава в ([\d.]+) блока$/, 'lava {1} blocks away'],
  [/^обрыв (\d+) блоков \((\w+)\)$/, 'drop {1} blocks ({2})'],
  [/^спуск (\d+) блоков$/, 'descend {1} blocks'],
  [/^крипер в ([\d.]+) блока$/, 'creeper {1} blocks away'],
  [/^([a-z_]+) стреляет$/, '{1} shoots at range'],
  [/^([a-z_]+) в упор \(([\d.]+)❤\)$/, '{1} in melee ({2}❤)'],
  [/^([a-z_]+): (.*)$/, (m) => `${m[1]}: ${HINT_EN[m[2]] ?? m[2]}`],
  [/^(под собой: обрыв )(.*)$/, 'drop below: {2}'],
];

/** @param {string} lang @param {string} ru */
function hint(lang, ru) {
  if (!lang || lang === 'ru' || typeof ru !== 'string') return ru;
  if (HINT_EN[ru]) return HINT_EN[ru];
  for (const [re, out] of HINT_PATTERNS) {
    const m = ru.match(re);
    if (!m) continue;
    if (typeof out === 'function') return out(m);
    return out.replace(/\{(\d)\}/g, (_, i) => m[Number(i)] ?? '');
  }
  return ru;
}

/** Переводит подсказки уже собранной сводки (advice у клеток, why у рефлекса). */
function localizeHints(hz, lang) {
  for (const h of hz.list ?? []) {
    if (h.advice) h.advice = hint(lang, h.advice);
    if (h.why) h.why = hint(lang, h.why);
    if (h.reason) h.reason = hint(lang, h.reason);
  }
  if (hz.reflex?.why) hz.reflex.why = hint(lang, hz.reflex.why);
  return hz;
}

export function perceiveHazards({ world, state, entities = [], time = null, inventory = [], dimension = 'overworld', lang = 'ru' } = {}) {
  const feet = state?.feet ?? { x: 0.5, y: 1, z: 0.5 };
  const inv = new Map((inventory ?? []).map((i) => [i.name, i.count]));
  const list = [];
  const icicle = world ? icicleThreat(world, feet) : null;
  if (icicle) list.push(icicle);
  const lava = world ? lavaThreat(world, feet) : null;
  if (lava) list.push(lava);
  const fall = world ? fallThreat(world, feet) : null;
  if (fall) list.push(fall);
  list.push(...(world ? cellThreats(world, feet) : []));
  const mobs = mobThreat(entities, feet);
  if (mobs) list.push(mobs);
  const dark = darknessThreat({ time, skyLight: state?.skyLight, hasTorch: inv.get('torch') ?? 0 });
  if (dark) list.push(dark);

  const weight = { icicle: 6, lava: 9, fall: 7, drowning: 8, suffocation: 10, freeze: 4, puncture: 3, falling_block: 5, mob_group: 0, darkness: 3 };
  const score = list.reduce((s, h) => s + (h.kind === 'mob_group' ? Math.min(10, h.dangerScore) : weight[h.kind] ?? 2), 0);
  const worst = [...list].sort((a, b) => (b.kind === 'mob_group' ? Math.min(10, b.dangerScore) : weight[b.kind] ?? 2) - (a.kind === 'mob_group' ? Math.min(10, a.dangerScore) : weight[a.kind] ?? 2))[0] ?? null;

  const hz = { score, list, worst, reflex: reflexFor(worst, { feet, world, state, inv }) };
  return lang === 'ru' ? hz : localizeHints(hz, lang);
}

/** Рефлекс: единственное действие, которое снимает худшую угрозу прямо сейчас. */
function reflexFor(worst, { feet, world, state, inv }) {
  if (!worst) return { action: 'none', why: 'чисто' };
  switch (worst.kind) {
    case 'icicle':
      return { action: 'step_aside', args: { meters: worst.lateralEscape }, why: `сосулька в ${worst.blocks[0].dist} блока(ах) над головой, урон до ${worst.maxDamage}❤` };
    case 'lava':
      return worst.distance < worst.safeDistance
        ? { action: 'retreat', args: { meters: worst.safeDistance - worst.distance + 0.5 }, why: `лава в ${worst.distance.toFixed(1)} блока` }
        : { action: 'none', why: 'лава далеко' };
    case 'fall':
      return worst.lethal
        ? { action: (inv.get('water_bucket') ? 'use_bucket' : 'build_bridge'), args: { dir: 'down' }, why: `обрыв ${worst.depth} блоков (${worst.bottom})` }
        : { action: 'staircase', args: { down: worst.depth }, why: `спуск ${worst.depth} блоков` };
    case 'drowning': case 'freeze': case 'puncture': case 'falling_block':
      return { action: 'step_aside', args: { meters: 1.5 }, why: worst.advice };
    case 'suffocation':
      return { action: 'dig_self_cell', args: { pos: worst.pos }, why: 'в этой клетке блок — копать, не входить' };
    case 'mob_group': {
      const n = worst.nearest;
      if (n.tactic === 'retreat_fast') return { action: 'retreat', args: { meters: 6, from: n }, why: `крипер в ${n.dist.toFixed(1)} блока` };
      if (n.tactic === 'cover_line_of_sight') return { action: 'wall_up', args: { item: inv.get('cobblestone') ? 'cobblestone' : 'dirt' }, why: `${n.name} стреляет` };
      if (n.tactic === 'sneak_away') return { action: 'sneak_away', args: { meters: 8 }, why: 'варден идёт на звук' };
      if (n.dist <= 2.2 && n.hostile) return { action: 'attack', args: { target: n }, why: `${n.name} в упор (${n.damage}❤)` };
      return { action: 'watch', args: null, why: `${n.name}: ${worst.advice}` };
    }
    case 'darkness':
      return { action: inv.get('torch') ? 'place_torch' : 'craft_torch', args: null, why: worst.advice };
    default:
      return { action: 'none', why: '—' };
  }
}

/**
 * Безопасный путь: A* по воздуховым клеткам, где цена растёт рядом с опасностями.
 * Никаких телепортов и «сквозь блоки» — только соседние клетки и то, что реально проходимо.
 * @returns {{ok:boolean, path?:{x,y,z}[], cost?:number, reason?:string, visited?:number}}
 */
export function safePath(world, from, to, { hazards = [], maxHeight = 2, avoid = ['lava', 'fire', 'icicle'], allowBreak = false, maxNodes = 4000 } = {}) {
  const blocked = new Map();
  for (const h of hazards) {
    if (h.kind === 'lava') for (const s of h.sources ?? [h.nearest].filter(Boolean)) blocked.set(key(s.pos?.x ?? s.x, s.pos?.y ?? s.y, s.pos?.z ?? s.z), 8);
    if (h.kind === 'icicle') for (const b of h.blocks) blocked.set(key(b.pos.x, b.pos.y, b.pos.z), 6);
    if (h.kind === 'mob_group') for (const m of h.mobs) blocked.set(key(Math.floor(m.x ?? 0), Math.floor(m.y ?? 0), Math.floor(m.z ?? 0)), 3);
  }
  const isLava = (x, y, z) => HAZARD_BLOCK[String(sampleBlock(world, x, y, z)?.name ?? '')] === 'lava';
  const passable = (p) => {
    const a = sampleBlock(world, p.x, p.y, p.z);
    const b = sampleBlock(world, p.x, p.y + 1, p.z);
    if (a && HAZARD_BLOCK[a.name] === 'lava') return false;
    if (a && a.solid && a.name !== 'air') return false;
    if (b && b.solid && b.name !== 'air') return false;
    // по lava-полу не ходим: ваниль там не стоит, а падение в лаву смертельно
    if (isLava(p.x, p.y - 1, p.z)) return false;
    return true;
  };
  /** соседство с лавой/огнём: законно, но дорого — путь выбирается в обход */
  const lavaNear = (p) => [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]
    .filter(([dx, dz]) => isLava(p.x + dx, p.y - 1, p.z + dz) || isLava(p.x + dx, p.y, p.z + dz)).length;
  const start = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
  const goal = { x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) };
  const open = [{ ...start, g: 0, f: 0, parent: null }];
  const best = new Map([ [key(start.x, start.y, start.z), 0 ]]);
  const dirs = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 0, 1], [-1, 0, -1], [1, 0, -1], [-1, 0, 1]];
  let visited = 0;
  while (open.length && visited < maxNodes) {
    open.sort((a, b) => a.f - b.f);
    const cur = open.shift(); visited++;
    if (cur.x === goal.x && cur.z === goal.z && Math.abs(cur.y - goal.y) <= maxHeight) {
      const path = [];
      for (let n = cur; n; n = n.parent) path.unshift({ x: n.x, y: n.y, z: n.z });
      return { ok: true, path, cost: cur.g, visited };
    }
    for (const [dx, , dz] of dirs) {
      for (const dy of [0, -1, 1]) {
        const p = { x: cur.x + dx, y: cur.y + dy, z: cur.z + dz };
        if (dy > 0 && !standsOn(world, p) && !allowBreak) continue;
        if (dy < -3) continue; // не прыгаем в обрыв глубже 3
        if (!passable(p)) continue;
        const penalty = (blocked.get(key(p.x, p.y, p.z)) ?? 0) + lavaNear(p) * 1.5;
        const g = cur.g + 1 + penalty + (dy === 0 ? 0 : 0.6);
        const k = key(p.x, p.y, p.z);
        if (best.has(k) && best.get(k) <= g) continue;
        best.set(k, g);
        open.push({ ...p, g, f: g + Math.hypot(p.x - goal.x, p.y - goal.y, p.z - goal.z), parent: cur });
      }
    }
  }
  return { ok: false, reason: `нет безопасного пути (${visited} клеток проверено)`, visited };
}

function standsOn(world, p) {
  const b = sampleBlock(world, p.x, p.y - 1, p.z);
  return Boolean(b && b.solid);
}

/** Проверка «не убьёт ли это действие»: используется вторичным ИИ перед каждым шагом. */
export function actionRisk(action, { world, state, hazards = [], lang = 'ru' }) {
  const R = (risk, why) => ({ risk, why: hint(lang, why) });
  const feet = state?.feet ?? { x: 0, y: 1, z: 0 };
  // принимаем и готовый объект цели, и «сырую» команду тела: dig 4,64,4 / goto 6,64,2
  const parse = (v) => {
    if (!v || typeof v !== 'string') return null;
    const n = v.split(',').map(Number);
    return n.length >= 3 && n.every(Number.isFinite) ? { x: n[0], y: n[1], z: n[2] } : null;
  };
  if (action && !action.target && Array.isArray(action.args)) action = { ...action, target: parse(action.args[0]) ?? action.target };
  if (action && !action.pos && Array.isArray(action.args)) action = { ...action, pos: parse(action.args[0]) ?? action.pos };
  if (action?.name === 'dig') {
    const t = action.target ?? {};
    const above = hazards.find((h) => h.kind === 'icicle');
    if (above && above.blocks.some((b) => b.pos.x === t.x && b.pos.z === t.z) && t.y >= feet.y) return R(9, 'копать колонну с сосулькой над собой');
    // считаем по самой цели, а не по «расстоянию до лавы от тела»: блок может быть в 6 клетках от лавы, а копаем мы край
    const lavaAt = (x, y, z) => HAZARD_BLOCK[String(sampleBlock(world, x, y, z)?.name ?? '')] === 'lava';
    if (lavaAt(t.x, t.y - 1, t.z) || lavaAt(t.x + 1, t.y, t.z) || lavaAt(t.x - 1, t.y, t.z) || lavaAt(t.x, t.y, t.z + 1) || lavaAt(t.x, t.y, t.z - 1)) {
      return R(8, 'копать блок вплотную к лаве или над ней');
    }
    const lava = hazards.find((h) => h.kind === 'lava');
    if (lava && lava.distance < 2.5 && Math.hypot((t.x ?? 0) - feet.x, (t.z ?? 0) - feet.z) < 2.5) return R(7, 'копать рядом с лавой');
    const under = sampleBlock(world, Math.floor(feet.x), Math.floor(feet.y) - 1, Math.floor(feet.z));
    const ft = fallThreat(world, feet);
    if (under && t.x === Math.floor(feet.x) && t.z === Math.floor(feet.z) && t.y === Math.floor(feet.y) - 1 && ft?.lethal) return R(10, 'под собой: обрыв ' + ft.depth);
  }
  if (action?.name === 'goto' || action?.name === 'move') {
    const p = action.pos ?? action.args?.[0] ?? {};
    const near = hazards.filter((h) => h.kind === 'lava' && Math.hypot((p.x ?? 0) - h.nearest.x, (p.z ?? 0) - h.nearest.z) < 2).length;
    if (near) return R(7, 'ход через лавовое поле');
  }
  return { risk: 0, why: hint(lang, 'ok') };
}
