/**
 * Perception — «что агент имеет право знать».
 *
 * Mineflayer получает весь чанк целиком, поэтому наивный агент видит руду сквозь
 * камень и «угадывает» алмазы под землёй. Это чит (в разговорах про Minecraft-AI
 * это называют «they cheat: privileged access to the world»).
 * Здесь знание ограничено тем, что реально可见: в радиусе обзора, с открытой
 * гранью и с прямой линией глаз→грань. Всё остальное — явно null/unknown.
 */

import { VANILLA } from './rules.js';
import { eyePos, faceExposed, FACE_NAMES, facePoint, lineOfSight, key } from './world.js';

export class Perception {
  constructor({ world, rules = VANILLA, radius = VANILLA.view.radiusBlocks, above = 16, below = 16 } = {}) {
    this.world = world;
    this.rules = rules;
    this.radius = radius;
    this.above = above;
    this.below = below;
    this.visible = new Set();
    this.scans = 0;
    this.xrayAttempts = 0;
  }

  /**
   * Автообновление: вызывается телом каждый тик (см. Autonomy.step / attachFairPlay),
   * модель просит об этом командой НЕ может — зрения как команды больше нет.
   * Возвращает снимок плюс дельту: что появилось и исчезло с прошлого тика.
   */
  refresh(botOrState) {
    const state = typeof botOrState?.state === 'function' ? botOrState.state() : botOrState;
    const before = new Set(this.visible.keys());
    const snap = this.observe(state);
    const after = new Set(this.visible.keys());
    const appeared = [...after].filter((k) => !before.has(k));
    const disappeared = [...before].filter((k) => !after.has(k));
    const valuables = [...this.visible.values()].filter((b) => /_ore$|ancient_debris|glowstone|obsidian/.test(String(b.name)));
    this.frames = (this.frames ?? 0) + 1;
    this.lastDiff = { appeared, disappeared, at: this.frames };
    return { ...snap, valuables, appeared, disappeared, frame: this.frames };
  }

  /** обновить множество видимых клеток из текущей позы игрока */
  observe(state) {
    const { feet, sneaking } = state;
    const eye = eyePos(feet, sneaking);
    const found = new Map();
    const x0 = Math.floor(eye.x - this.radius), x1 = Math.ceil(eye.x + this.radius);
    const y0 = Math.floor(eye.y - this.below), y1 = Math.ceil(eye.y + this.above);
    const z0 = Math.floor(eye.z - this.radius), z1 = Math.ceil(eye.z + this.radius);

    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        for (let z = z0; z <= z1; z++) {
          if (!this.world.isSolid(x, y, z)) continue;
          if (!this.world.isLoaded(x, y, z)) continue; // выгруженный чанк = не существует
          if (!FACE_NAMES.some((f) => faceExposed(this.world, { x, y, z }, f))) continue;
          const hit = FACE_NAMES.some((f) => {
            const p = facePoint({ x, y, z }, f);
            return lineOfSight(this.world, eye, p, { ignore: { x, y, z } }).visible;
          });
          if (!hit) continue;
          const b = this.world.get(x, y, z);
          found.set(key(x, y, z), { name: b.name, hardness: b.hardness ?? null, x, y, z });
        }
      }
    }
    this.visible = new Map(found);
    this.scans++;
    this.pose = { feet: state.feet, sneaking: state.sneaking };
    return this.snapshot();
  }

  /** знает ли агент про эту клетку (для гейта) */
  knows(pos) {
    return this.visible.has(key(pos.x, pos.y, pos.z));
  }

  /** «агент попросил то, чего не видит» — флаг X-ray-намерения */
  auditTarget(pos) {
    if (this.knows(pos)) return { ok: true };
    this.xrayAttempts++;
    return {
      ok: false, code: 'unknown_block',
      reason: `клетка ${key(pos.x, pos.y, pos.z)} не видима из текущей позиции`,
      fix: 'подойти/повернуть голову и сделать scan',
    };
  }

  /**
   * Снимок для LLM: только легальные наблюдения.
   * Отсортирован от ближнего к дальнему (ценное — чуть выше по приоритету), иначе
   * среза по лимиту «доходит» только дальний край, и агент не видит руду под ногами.
   */
  snapshot({ limit = 220, center = null, valuable = /_ore$|ancient_debris|glowstone|obsidian/ } = {}) {
    const eye = center ?? (this.pose ? eyePos(this.pose.feet, this.pose.sneaking) : null);
    const all = [...this.visible.values()].map((b) => {
      const d = eye ? Math.hypot(b.x + 0.5 - eye.x, b.y + 0.5 - eye.y, b.z + 0.5 - eye.z) : 0;
      return { name: b.name, x: b.x, y: b.y, z: b.z, hardness: b.hardness ?? null, dist: Math.round(d * 100) / 100, rank: valuable.test(String(b.name)) ? -25 : 0 };
    });
    all.sort((a, b) => (a.dist + a.rank) - (b.dist + b.rank));
    const blocks = all.slice(0, limit).map(({ hardness, rank, ...b }) => b);
    return {
      blocks,
      truncated: this.visible.size > blocks.length,
      hidden: 'unknown — агент не видит сквозь блоки и не знает, что в unloaded-чанках',
      stats: { visible: this.visible.size, scans: this.scans },
    };
  }
}
