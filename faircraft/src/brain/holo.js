/**
 * Мысленные голограммы: 3D-модель мира в голове агента + чертежи построек.
 *
 * Три задачи:
 *  1. **Память-голограмма** (HoloMind.remember): то, что тело уже видело, с уверенностью и
 *     затуханием. Модель видит мир только в радиусе обзора — голограмма даёт ей «память
 *     помещения» без читерского X-ray: знаем только то, что реально видели.
 *  2. **Голограмма для нейросети** (render/renderPrompt): компактный ASCII-срез окрестности,
 *     который подставляется в промпт — LLM думает пространственно, а не наугад.
 *  3. **Чертежи построек** (blueprint + buildQueue + diff): мысленная постройка → очередь
 *     шагов (крафт/сбор/установка) → сверка с реальностью (что уже стоит, чего не хватает).
 */

import { key, sampleBlock } from '../fairness/world.js';

const GLYPH = {
  air: ' ', stone: '▓', cobblestone: '▓', deepslate: '▒', dirt: '░', grass_block: '▒',
  oak_log: '║', log: '║', planks: '≡', iron_ore: '◉', coal_ore: '◍', diamond_ore: '◆',
  gold_ore: '●', torch: '!', water: '~', lava: '%', sand: '.', gravel: ',',
  obsidian: '█', glass: '□', snow: '*', ice: '▢', bedrock: '▀', chest: '▤', crafting_table: '▥',
  furnace: '▩', ladder: '|', scaffolding: '|', pointed_dripstone: '▼', dripstone_block: '▼',
};
const g = (name) => GLYPH[name] ?? (name ? '▪' : ' ');

/** @param {{radius?:number, decay?:number, maxCells?:number, clock?:{now:()=>number}}} o */
export class HoloMind {
  constructor({ radius = 12, decay = 0.00002, maxCells = 60000, clock = { now: () => Date.now() } } = {}) {
    this.radius = radius;
    this.decay = decay;
    this.maxCells = maxCells;
    this.clock = clock;
    /** key → {name, solid, conf, seenAt, seen:n, source} */
    this.cells = new Map();
    this.origin = { x: 0, y: 64, z: 0 };
    this.stats = { observed: 0, frames: 0, recalled: 0, blueprints: 0 };
  }

  /** вобрать наблюдение (visible_blocks / blocks / world-снимок) */
  remember(obs = {}, { source = 'vision', at = null } = {}) {
    const blocks = obs.visible_blocks ?? obs.blocks ?? [];
    const t = at ?? this.clock.now();
    if (obs.feet ?? obs.agent?.position) {
      const f = obs.feet ?? obs.agent.position;
      this.origin = { x: Math.round(f.x), y: Math.round(f.y), z: Math.round(f.z) };
    }
    for (const b of blocks) {
      const p = b.pos ?? b;
      const k = key(Math.round(p.x), Math.round(p.y), Math.round(p.z));
      const prev = this.cells.get(k);
      const conf = Math.min(1, (prev?.conf ?? 0.2) + 0.4);
      this.cells.set(k, {
        name: b.name ?? 'unknown', solid: b.solid !== false, conf,
        seenAt: t, seen: (prev?.seen ?? 0) + 1, source,
        reachable: b.reachable ?? prev?.reachable ?? null,
        harvest: b.harvest_level ?? prev?.harvest ?? null,
      });
      this.stats.observed++;
    }
    this.stats.frames++;
    if (this.cells.size > this.maxCells) this.prune();
    return this;
  }

  /** затухание уверенности: то, что давно не видели, становится гипотезой */
  prune({ keepAbove = 0.05, now = this.clock.now() } = {}) {
    let dropped = 0;
    for (const [k, c] of this.cells) {
      const age = now - c.seenAt;
      c.conf = Math.max(0, c.conf - age * this.decay);
      if (c.conf < keepAbove) { this.cells.delete(k); dropped++; }
    }
    return dropped;
  }

  recall(x, y, z) {
    const c = this.cells.get(key(Math.round(x), Math.round(y), Math.round(z)));
    if (c) this.stats.recalled++;
    return c ?? null;
  }

  /** «увиденные» руды, которые сейчас вне поля зрения — память, а не X-ray */
  rememberedValuables({ names = ['diamond_ore', 'iron_ore', 'coal_ore', 'gold_ore', 'deepslate_diamond_ore'] } = {}) {
    const out = [];
    for (const [k, c] of this.cells) {
      if (!names.some((n) => (c.name ?? '').includes(n.replace('_ore', '')))) continue;
      const [x, y, z] = k.split(',').map(Number);
      out.push({ pos: { x, y, z }, name: c.name, conf: Number(c.conf.toFixed(2)), seenAgoMs: this.clock.now() - c.seenAt });
    }
    return out.sort((a, b) => b.conf - a.conf).slice(0, 24);
  }

  /** горизонтальный срез (этаж) — ASCII-голограмма */
  slice({ y, span = 7, fill = ' ' } = {}) {
    const rows = [];
    for (let dz = -span; dz <= span; dz++) {
      let line = '';
      for (let dx = -span; dx <= span; dx++) {
        const c = this.cells.get(key(this.origin.x + dx, y, this.origin.z + dz));
        if (!c) { line += fill; continue; }
        line += c.conf < 0.4 ? '?' : g(c.name);
      }
      rows.push(line);
    }
    const mid = span;
    rows[mid] = rows[mid].slice(0, mid) + '@' + rows[mid].slice(mid + 1);
    return rows;
  }

  /** изометрическая проекция: «голограмма» целиком, несколько этажей в столбик.
   *  down — сколько этажей показать под ногами (иначе пол всегда «пусто») */
  hologram({ levels = 3, span = 6, center = null, down = 1 } = {}) {
    const saved = this.origin;
    if (center) this.origin = { x: Math.round(center.x), y: Math.round(center.y), z: Math.round(center.z) };
    const out = [];
    for (let dy = levels - 1; dy >= -down; dy--) {
      out.push(`y=${this.origin.y + dy}`);
      out.push(...this.slice({ y: this.origin.y + dy, span }));
      out.push('');
    }
    this.origin = saved;
    return out.join('\n');
  }

  /** кадры вращающейся голограммы для UI (renderer анимирует их как «мысли сети») */
  frames({ levels = 3, span = 5, turns = 4, down = 1 } = {}) {
    const layers = [];
    for (let dy = levels - 1; dy >= -down; dy--) layers.push(this.slice({ y: this.origin.y + dy, span }));
    const out = [];
    let cur = layers.map((rows) => [...rows]);
    for (let t = 0; t < Math.max(1, turns); t++) {
      out.push({ turn: t, layers: cur.map((rows) => rows.join('\n')) });
      cur = cur.map(rotate90);
    }
    return out;
  }

  /** текст для промпта модели: компактно, без разметки-мусора */
  renderPrompt({ levels = 3, span = 5 } = {}) {
    const lines = [`голограмма (видено клеток: ${this.cells.size}, центр ${this.origin.x},${this.origin.y},${this.origin.z}; ▓ камень, ◉ железо, ◍ уголь, ◆ алмаз, ░ земля, @ — ты):`];
    for (const l of this.hologram({ levels, span }).split('\n')) if (l.trim()) lines.push('  ' + l);
    const remembered = this.rememberedValuables();
    if (remembered.length) lines.push('  видел раньше (вне поля зрения сейчас): ' + remembered.slice(0, 6).map((r) => `${r.name}@${r.pos.x},${r.pos.y},${r.pos.z}(${r.conf})`).join(' '));
    return lines.join('\n');
  }

  /** --- чертежи --- */
  blueprint(name, { at = null, size = 3, facing = 'south', params = {} } = {}) {
    const gen = BLUEPRINTS[name];
    if (!gen) return { ok: false, error: `нет чертежа «${name}». Есть: ${Object.keys(BLUEPRINTS).join(', ')}` };
    const origin = at ?? this.origin;
    const cells = gen({ at: origin, size, facing, ...params }).map((c, i) => ({ ...c, step: i + 1 }));
    const need = new Map();
    for (const c of cells) need.set(c.item, (need.get(c.item) ?? 0) + 1);
    this.stats.blueprints++;
    return {
      ok: true, name, origin, facing, cells,
      need: [...need.entries()].map(([item, count]) => ({ item, count })),
      bounds: boundsOf(cells),
      hologram: this.previewBlueprint(cells, { levels: 3 }),
      volume: cells.length,
    };
  }

  /** голограмма чертежа (то, что сеть «представляет» до стройки) */
  previewBlueprint(cells, { levels = 3 } = {}) {
    const b = boundsOf(cells);
    const rows = [];
    for (let y = b.maxY; y >= Math.max(b.minY, b.maxY - levels + 1); y--) {
      rows.push(`y=${y}`);
      for (let z = b.minZ; z <= b.maxZ; z++) {
        let line = '';
        for (let x = b.minX; x <= b.maxX; x++) {
          const c = cells.find((q) => q.x === x && q.y === y && q.z === z);
          line += c ? g(c.item) : ' ';
        }
        rows.push(line);
      }
      rows.push('');
    }
    return rows.join('\n');
  }

  /**
   * Очередь стройки: сначала всё, чего нет в инвентаре (craft/collect по плану рецептов),
   * затем установка блоков снизу вверх (иначе повиснет в воздухе).
   * @param {ReturnType<HoloMind['blueprint']>} bp
   * @param {{inventory?:Array, plan?:function, has?:function}} ctx
   */
  buildQueue(bp, { inventory = [], plan = null, recipes = null } = {}) {
    if (!bp?.ok) return { ok: false, reason: 'нет чертежа' };
    const have = new Map(inventory.map((i) => [i.name, i.count]));
    const gather = [];
    for (const { item, count } of bp.need) {
      if (item === 'air') continue; // проём: там ничего не ставим
      const missing = Math.max(0, count - (have.get(item) ?? 0));
      if (!missing) continue;
      const p = plan?.(item, missing) ?? null;
      gather.push({ item, missing, via: p ? (p.steps?.length ? 'plan' : 'gather') : (recipes ? 'unknown' : 'inventory'), plan: p });
    }
    const place = bp.cells.filter((c) => c.item !== 'air')
      .sort((a, b) => a.y - b.y || Math.hypot(a.x - bp.origin.x, a.z - bp.origin.z) - Math.hypot(b.x - bp.origin.x, b.z - bp.origin.z))
      .map((c) => ({ action: 'place', x: c.x, y: c.y, z: c.z, item: c.item, face: c.face ?? 'top', layer: c.y - boundsOf(bp.cells).minY, why: c.why ?? null }));
    return { ok: true, gather, place, total: place.length, blocks: bp.need, name: bp.name };
  }

  /** сверка голограммы с реальностью: что стоит, чего нет, что лишнее */
  diff(bp, world) {
    const placed = []; const missing = []; const wrong = []; let openings = 0;
    for (const c of bp.cells) {
      if (c.item === 'air') { openings++; continue; }
      const real = sampleBlock(world, c.x, c.y, c.z) ?? this.recall(c.x, c.y, c.z);
      if (!real || real.name === 'air') missing.push({ ...c, why: 'пусто' });
      else if (real.name === c.item) placed.push(c);
      else wrong.push({ ...c, actual: real.name });
    }
    const done = placed.length;
    const total = bp.cells.length - openings; // окно/дверной проём ставить не надо — в прогресс не входит
    return { ok: true, placed: done, missing, wrong, openings, total, progress: total ? done / total : 1 };
  }

  report() {
    return { cells: this.cells.size, origin: this.origin, valuable_memories: this.rememberedValuables().length, ...this.stats };
  }
}

/** поворот слоя на 90° по часовой (ряды строк → ряды строк) */
function rotate90(rows) {
  const h = rows.length; const w = rows[0]?.length ?? 0;
  const out = [];
  for (let i = 0; i < w; i++) {
    let s = '';
    for (let j = h - 1; j >= 0; j--) s += rows[j]?.[i] ?? ' ';
    out.push(s);
  }
  return out;
}

function boundsOf(cells) {
  if (!cells.length) return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
  return {
    minX: Math.min(...cells.map((c) => c.x)), maxX: Math.max(...cells.map((c) => c.x)),
    minY: Math.min(...cells.map((c) => c.y)), maxY: Math.max(...cells.map((c) => c.y)),
    minZ: Math.min(...cells.map((c) => c.z)), maxZ: Math.max(...cells.map((c) => c.z)),
  };
}

/** ориентация: ширина идёт по X, глубина по Z (для facing west/east меняем местами) */
function axes(facing) {
  return facing === 'west' || facing === 'east' ? { w: 'z', d: 'x' } : { w: 'x', d: 'z' };
}
function cell(at, facing, dx, dy, dz, item, why = null) {
  const a = axes(facing);
  const x = a.w === 'x' ? at.x + dx : at.x + dz;
  const z = a.w === 'x' ? at.z + dx : at.z + dz;
  return { x: Math.floor(x), y: Math.floor(at.y) + dy, z: Math.floor(z), item, why, face: 'top' };
}

/** Библиотека «мысленных построек». Каждая — функция, возвращающая список клеток. */
export const BLUEPRINTS = {
  /** норка 3×3×2: переждать ночь/вардена */
  shelter({ at, size = 3 }) {
    const out = []; const r = Math.max(1, Math.floor(size / 2));
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      const edge = Math.abs(dx) === r || Math.abs(dz) === r;
      if (!edge) continue;
      out.push(cell(at, 'south', dx, 0, dz, 'dirt', 'стена'));
      out.push(cell(at, 'south', dx, 1, dz, 'dirt', 'стена'));
    }
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) out.push(cell(at, 'south', dx, 2, dz, 'dirt', 'крыша'));
    out.push(cell(at, 'south', 0, 1, -r, 'air', 'дверной проём'));
    out.push(cell(at, 'south', 0, 0, 0, 'torch', 'свет внутри'));
    return dedupe(out);
  },
  /** домик с дверью и факелами */
  hut({ at, size = 5, facing = 'south' }) {
    const out = []; const r = Math.max(1, Math.floor(size / 2));
    for (let y = 0; y <= 3; y++) {
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
        const edge = Math.abs(dx) === r || Math.abs(dz) === r;
        const corner = Math.abs(dx) === r && Math.abs(dz) === r;
        if (y === 3) { out.push(cell(at, facing, dx, y, dz, corner ? 'oak_log' : 'planks', 'крыша')); continue; }
        if (!edge) { if (y === 0 && dx === 0 && dz === 0) out.push(cell(at, facing, 0, 1, 0, 'torch', 'свет')); continue; }
        const door = facing === 'south' && dz === -r && dx === 0 && (y === 0 || y === 1);
        const window = y === 2 && (Math.abs(dx) === r) && dz === 0;
        out.push(cell(at, facing, dx, y, dz, door ? 'air' : window ? 'glass' : 'planks', door ? 'дверной проём' : window ? 'окно' : 'стена'));
      }
    }
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) if (!out.some((c) => c.x === at.x + dx && c.y === at.y && c.z === at.z + dz)) out.push(cell(at, facing, dx, -1, dz, 'planks', 'пол'));
    return dedupe(out);
  },
  /** винтовая лесенка в руду (безопасный спуск вместо прыжка в яму) */
  staircase({ at, depth = 8, facing = 'south' }) {
    const out = [];
    for (let i = 0; i < depth; i++) {
      const dx = i % 2 === 0 ? 0 : 1;
      const dz = Math.floor(i / 2);
      out.push(cell(at, facing, dx, -i - 1, dz, 'cobblestone', `ступень ${i + 1}`));
      if (i % 3 === 2) out.push(cell(at, facing, dx, -i, dz, 'torch', 'свет в шахте'));
    }
    return dedupe(out);
  },
  /** мост через лава/пропасть: столбы + настил */
  bridge({ at, length = 6, facing = 'south' }) {
    const out = [];
    for (let i = 0; i < length; i++) {
      out.push(cell(at, facing, 0, 0, i, 'cobblestone', 'настил'));
      out.push(cell(at, facing, 1, 0, i, 'cobblestone', 'настил шире'));
      if (i % 2 === 0) out.push(cell(at, facing, 0, 1, i, 'fence', 'перила'));
    }
    return dedupe(out);
  },
  /** подсвеченный коридор 2×1 с факелами каждые 6 блоков */
  tunnel({ at, length = 12, facing = 'south' }) {
    const out = [];
    for (let i = 0; i < length; i++) {
      out.push(cell(at, facing, 0, 0, i, 'air', 'проход'));
      out.push(cell(at, facing, 0, 1, i, 'air', 'потолок срезан'));
      out.push(cell(at, facing, 1, 1, i, 'torch', 'факел'));
      out.push(cell(at, facing, -1, 1, i, 'torch', 'факел'));
    }
    return dedupe(out);
  },
  /** ферма пшеницы: вода в центре, грядки, свет */
  farm({ at, size = 5 }) {
    const out = []; const r = Math.max(1, Math.floor(size / 2));
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      if (dx === 0 && dz === 0) { out.push(cell(at, 'south', 0, 0, 0, 'water', 'вода')); continue; }
      out.push(cell(at, 'south', dx, 0, dz, 'farmland', 'грядка'));
      out.push(cell(at, 'south', dx, 1, dz, 'wheat', 'посев'));
    }
    out.push(cell(at, 'south', r, 3, r, 'torch', 'свет'));
    return dedupe(out);
  },
  /** рамка портала 4×5 (обсидиан) — классический «сложный» чертёж */
  portal({ at, facing = 'south' }) {
    const out = [];
    for (let y = 0; y <= 4; y++) for (let dx = -1; dx <= 2; dx++) {
      const frame = y === 0 || y === 4 || dx === -1 || dx === 2;
      out.push(cell(at, facing, dx, y, 0, frame ? 'obsidian' : 'air', frame ? 'рамка' : 'внутренность'));
    }
    return dedupe(out);
  },
  /** склад: сундуки стеной + верстак + печь (полезно для задач «принеси/сложи») */
  storage({ at, facing = 'south' }) {
    const out = [];
    for (let dx = 0; dx < 3; dx++) out.push(cell(at, facing, dx, 0, 0, 'chest', 'сундук'));
    out.push(cell(at, facing, 0, 1, 0, 'chest', 'второй ярус'));
    out.push(cell(at, facing, 3, 0, 0, 'crafting_table', 'верстак'));
    out.push(cell(at, facing, 4, 0, 0, 'furnace', 'печь'));
    return dedupe(out);
  },
};

function dedupe(cells) {
  const seen = new Set();
  return cells.filter((c) => { const k = key(c.x, c.y, c.z); if (seen.has(k)) return false; seen.add(k); return true; });
}

export const BLUEPRINT_NAMES = Object.keys(BLUEPRINTS);
