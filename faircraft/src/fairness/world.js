/**
 * Геометрия мира: координаты, хитбоксы, видимость грани, дистанция до блока.
 * Ровно так же считает ванилла, когда решает, имеет ли игрок право копать этот блок.
 */

import { VANILLA } from './rules.js';

export const key = (x, y, z) => `${x},${y},${z}`;
export const parseKey = (k) => k.split(',').map(Number);

export function blockAabb({ x, y, z }) {
  return { min: { x, y, z }, max: { x: x + 1, y: y + 1, z: z + 1 } };
}

/** Простейшая карта блоков: Map<'x,y,z', {name, solid, hardness}> */
export class SimpleWorld {
  constructor(blocks = new Map(), { defaultSolid = false } = {}) {
    this.blocks = blocks instanceof Map ? blocks : new Map(Object.entries(blocks));
    this.defaultSolid = defaultSolid;
    this.loaded = null; // Set<chunkKey> — если задан, блоки вне загруженных чанков «не существуют»
  }

  static fromSpec(rows) {
    const map = new Map();
    for (const [name, xyz] of rows) {
      const [x, y, z] = xyz;
      map.set(key(x, y, z), { name, solid: name !== 'air' });
    }
    return new SimpleWorld(map);
  }

  get(x, y, z) {
    const b = this.blocks.get(key(Math.floor(x), Math.floor(y), Math.floor(z)));
    if (b) return b;
    return { name: 'air', solid: this.defaultSolid };
  }

  isLoaded(x, y, z) {
    if (!this.loaded) return true;
    return this.loaded.has(`${Math.floor(x) >> 4},${Math.floor(z) >> 4}`);
  }

  set(x, y, z, block) {
    const k = key(Math.floor(x), Math.floor(y), Math.floor(z));
    if (!block || block.name === 'air') this.blocks.delete(k);
    else this.blocks.set(k, block);
    return this;
  }

  isSolid(x, y, z) {
    return Boolean(this.get(x, y, z).solid);
  }
}

/** единая точка чтения блока: SimpleWorld.get / mineflayer.getBlock / map / plain object */
export function sampleBlock(world, x, y, z) {
  if (!world) return null;
  const fx = Math.floor(x); const fy = Math.floor(y); const fz = Math.floor(z);
  if (typeof world.get === 'function') { const b = world.get(fx, fy, fz); if (b) return b.name === 'air' ? b : b; }
  if (typeof world.getBlock === 'function') { const b = world.getBlock(fx, fy, fz); if (b && b.name) return b; }
  if (world.blocks instanceof Map) return world.blocks.get(key(fx, fy, fz)) ?? null;
  if (world.map) return world.map[key(fx, fy, fz)] ?? null;
  return null;
}

export function isSolidAt(world, x, y, z) {
  const b = sampleBlock(world, x, y, z);
  return Boolean(b && b.name !== 'air' && b.solid !== false);
}

export function playerAabb(feet, sneaking) {
  const h = sneaking ? VANILLA.player.heightSneaking : VANILLA.player.heightStanding;
  const half = VANILLA.player.width / 2;
  return {
    min: { x: feet.x - half, y: feet.y, z: feet.z - half },
    max: { x: feet.x + half, y: feet.y + h, z: feet.z + half },
  };
}

export function eyePos(feet, sneaking) {
  return {
    x: feet.x,
    y: feet.y + (sneaking ? VANILLA.player.eyeSneaking : VANILLA.player.eyeStanding),
    z: feet.z,
  };
}

/**
 * Реальный AABB клетки с учётом неполных блоков: { h: 0.5 } — нижняя половина
 * (нижняя плита), { h: 0.5, y0: 0.5 } — верхняя половина (верхняя плита/трап над головой).
 * Именно такие блоки и создают ситуацию «встать нельзя, а красться можно».
 */
export function cellBox(world, x, y, z) {
  const b = world.get(x, y, z);
  if (!b || !b.solid) return null;
  const y0 = y + (b.y0 ?? 0);
  const h = b.h ?? 1;
  return { min: { x, y: y0, z }, max: { x: x + 1, y: y0 + h, z: z + 1 } };
}

function boxHit(a, b) {
  return a.min.x < b.max.x - 1e-9 && a.max.x > b.min.x + 1e-9 &&
    a.min.y < b.max.y - 1e-9 && a.max.y > b.min.y + 1e-9 &&
    a.min.z < b.max.z - 1e-9 && a.max.z > b.min.z + 1e-9;
}

/** Пролезает ли стоячий/присевший хитбокс в эту позицию. */
export function fits(world, feet, sneaking) {
  const box = playerAabb(feet, sneaking);
  const x0 = Math.floor(box.min.x), x1 = Math.floor(box.max.x);
  const y0 = Math.floor(box.min.y), y1 = Math.floor(box.max.y);
  const z0 = Math.floor(box.min.z), z1 = Math.floor(box.max.z);
  for (let x = x0; x <= x1; x++)
    for (let y = y0; y <= y1; y++)
      for (let z = z0; z <= z1; z++) {
        const cell = cellBox(world, x, y, z);
        if (cell && boxHit(box, cell)) return false;
      }
  return true;
}

/** точка внутри твердого блока? (глава/ноги «в камне» = no-clip) */
export function insideSolid(world, point) {
  const x = Math.floor(point.x), y = Math.floor(point.y), z = Math.floor(point.z);
  const cell = cellBox(world, x, y, z);
  if (!cell) return false;
  return point.x > cell.min.x && point.x < cell.max.x &&
    point.y > cell.min.y && point.y < cell.max.y &&
    point.z > cell.min.z && point.z < cell.max.z;
}

/** Свободна ли клетка для головы (блок над ногами в диапазоне 1.27..1.8 — зона «головы»). */
export function headBlocked(world, feet) {
  return !fits(world, feet, false);
}
export function bodyBlocked(world, feet) {
  return !fits(world, feet, true);
}

const FACES = {
  up: [0.5, 1, 0.5], down: [0.5, 0, 0.5],
  north: [0.5, 0.5, 0], south: [0.5, 0.5, 1],
  west: [0, 0.5, 0.5], east: [1, 0.5, 0.5],
};
export const FACE_NAMES = Object.keys(FACES);
export const FACE_OFFSET = {
  up: [0, 1, 0], down: [0, -1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0],
};

/** центр грани блока в мировых координатах */
export function facePoint(pos, face) {
  const [dx, dy, dz] = FACES[face];
  return { x: pos.x + dx, y: pos.y + dy, z: pos.z + dz };
}

/**
 * Грань открыта (соседняя клетка не прикрывает её целиком)?
 * Учитывает неполные блоки: над блоком верхняя плита (y0=0.5) — грань всё ещё
 * видна в зазоре 0.5 блока, и копать по ней легально.
 */
export function faceExposed(world, pos, face) {
  const [dx, dy, dz] = FACE_OFFSET[face];
  const nb = cellBox(world, pos.x + dx, pos.y + dy, pos.z + dz);
  if (!nb) return true;
  const eps = 1e-6;
  // грань открыта, только если сосед к ней вообще не примыкает
  if (face === 'up') return nb.min.y > pos.y + 1 + eps;      // плита сверху оставляет зазор
  if (face === 'down') return nb.max.y < pos.y - eps;        // плита снизу — то же самое
  return false;                                             // боковые: неполный блок всё равно прикрывает
}

/**
 * Есть ли прямая линия глаз → точка на грани, не перекрытая другим блоком.
 * Шаг 0.05 блока — соизмеримо с тем, как ванильный raycast перебирает клетки при выборе цели.
 */
export function lineOfSight(world, from, to, { ignore = null, step = 0.05 } = {}) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const len = Math.hypot(dx, dy, dz);
  const n = Math.max(1, Math.ceil(len / step));
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const x = from.x + dx * t, y = from.y + dy * t, z = from.z + dz * t;
    const bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
    if (ignore && bx === ignore.x && by === ignore.y && bz === ignore.z) continue;
    // считаем только реальное пересечение с AABB блока: нижняя/верхняя плита
    // и ступень не перекрывают луч целиком
    if (t < 1 - 1e-9 && insideSolid(world, { x, y, z })) {
      return { visible: false, blockedAt: { x: bx, y: by, z: bz } };
    }
  }
  return { visible: true, blockedAt: null };
}

/** расстояние от точки до ближайшей точки AABB блока (как distanceSquared в ванилле) */
export function distanceToBlock(from, pos) {
  const b = blockAabb(pos);
  const cx = Math.max(b.min.x, Math.min(from.x, b.max.x));
  const cy = Math.max(b.min.y, Math.min(from.y, b.max.y));
  const cz = Math.max(b.min.z, Math.min(from.z, b.max.z));
  return Math.hypot(from.x - cx, from.y - cy, from.z - cz);
}

/**
 * Единый ответ на вопрос «может ли игрок в этом состоянии достать до этого блока».
 * Возвращает выбранную грань, точку попадания, расстояние и причину отказа.
 */
export function bestReach(world, { feet, sneaking, target, maxDistance = VANILLA.reach.block }) {
  const eye = eyePos(feet, sneaking);
  const candidates = [];
  for (const face of FACE_NAMES) {
    if (!faceExposed(world, target, face)) continue;
    const point = facePoint(target, face);
    const dist = Math.hypot(eye.x - point.x, eye.y - point.y, eye.z - point.z);
    if (dist > maxDistance + VANILLA.reach.tolerance) continue;
    const los = lineOfSight(world, eye, point, { ignore: target });
    if (!los.visible) continue;
    candidates.push({ face, point, dist, blockDistance: distanceToBlock(eye, target) });
  }
  candidates.sort((a, b) => a.dist - b.dist);
  if (candidates.length) return { ok: true, eye, ...candidates[0] };

  // причина отказа — важна, чтобы модель училась, а не повторяла чит
  const anyExposed = FACE_NAMES.filter((f) => faceExposed(world, target, f));
  if (!anyExposed.length) {
    return { ok: false, eye, code: 'no_exposed_face', reason: 'у блока нет ни одной открытой грани — копать сквозь блок нельзя' };
  }
  const nearest = Math.min(...anyExposed.map((f) => {
    const p = facePoint(target, f);
    return Math.hypot(eye.x - p.x, eye.y - p.y, eye.z - p.z);
  }));
  if (nearest > maxDistance + VANILLA.reach.tolerance) {
    return { ok: false, eye, code: 'out_of_reach', distance: nearest, maxDistance, reason: `слишком далеко: ${nearest.toFixed(2)} > ${maxDistance}` };
  }
  return { ok: false, eye, code: 'no_line_of_sight', reason: 'нет прямой видимости грани — попытка копать сквозь стену (X-ray)' };
}
