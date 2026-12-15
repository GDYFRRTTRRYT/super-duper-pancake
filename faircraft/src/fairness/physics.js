/**
 * MotionAuditor — детектор полётов, ускорений и «сквозь стены».
 *
 * Тело шлёт каждый тик сэмпл { t, feet, onGround, velocity, jumped }.
 * Аудитор сравнивает его с тем, что допускает гравитация ваниллы.
 * Нарушения не «исправляются» молча: действие блокируется, агент получает
 * объяснение, а в отчёт идёт строка, чтобы человек видел попытки чита.
 */

import { VANILLA } from './rules.js';
import { fits } from './world.js';

export const VIOLATION = {
  flight: 'agent поднимается/висит в воздухе без прыжка',
  speedhack: 'горизонтальная скорость выше легальной',
  teleport: 'смещение больше чем на один шаг за тик',
  noclip: 'хитбокс внутри блоков',
  fall_boost: 'падение быстрее терминальной скорости',
};

export class MotionAuditor {
  constructor({ rules = VANILLA, world = null, log = () => {}, now = () => Date.now() } = {}) {
    this.rules = rules;
    this.world = world;
    this.log = log;
    this.now = now;
    this.prev = null;
    this.airTicks = 0;
    this.jumpedAt = -Infinity;
    this.violations = [];
    this.samples = 0;
    this.clean = true;
  }

  reset() { this.prev = null; this.airTicks = 0; this.violations = []; this.clean = true; }

  /** @returns {{ok:boolean, code?:string, reason?:string, fix?:string}} */
  tick(sample) {
    const M = this.rules.motion;
    this.samples++;
    const out = [];
    const prev = this.prev;
    const t = sample.t ?? this.now();

    if (sample.jumped) this.jumpedAt = t;

    if (prev) {
      const dt = Math.max(1, t - prev.t) / 1000;
      const dx = sample.feet.x - prev.feet.x, dy = sample.feet.y - prev.feet.y, dz = sample.feet.z - prev.feet.z;
      const horiz = Math.hypot(dx, dz) / dt;
      const vert = dy / dt;

      // 1) телепорт / no-clip рывком
      if (Math.hypot(dx, dy, dz) > M.teleportJump && !sample.respawned) {
        out.push({ code: 'teleport', message: VIOLATION.teleport, fix: 'ходить ногами (goto), не teleport()' });
      }

      // 2) скорость
      const maxSpeed = sample.sprinting ? M.sprintSpeed : M.walkSpeed;
      if (horiz > maxSpeed * 1.35 && prev.onGround !== false) {
        out.push({ code: 'speedhack', message: `${VIOLATION.speedhack}: ${horiz.toFixed(2)} блоков/с при лимите ${maxSpeed}`, fix: 'убрать sprint-спам и setVelocity()' });
      }

      // 3) полёт: вертикаль вверх без прыжка, либо висение в воздухе
      if (!sample.onGround) {
        this.airTicks++;
        const sinceJump = t - this.jumpedAt;
        const airborneLegally = sinceJump <= M.jumpAirTicks * this.rules.tickMs;
        if (vert > 0.2 && !airborneLegally) {
          out.push({ code: 'flight', message: `${VIOLATION.flight}: +${vert.toFixed(2)} блоков/с в воздухе ${this.airTicks} тиков после прыжка`, fix: 'не использовать fly/jetpack-трюки; спускаться лесенкой' });
        }
        if (this.airTicks > 40 && Math.abs(vert) < 0.1) {
          out.push({ code: 'flight', message: 'зависание в воздухе (hover) больше 2 секунд', fix: 'приземлиться' });
        }
      } else {
        this.airTicks = 0;
      }

      // 4) слишком быстрое падение
      if (vert < -M.maxFallSpeed * 1.15) {
        out.push({ code: 'fall_boost', message: `${VIOLATION.fall_boost}: ${vert.toFixed(1)} блоков/с`, fix: 'падение — это не управление' });
      }
    }

    // 5) no-clip по геометрии
    if (this.world && !fits(this.world, sample.feet, sample.sneaking)) {
      out.push({ code: 'noclip', message: VIOLATION.noclip, fix: 'выйти из блока шагом, а не packet-обманкой' });
    }

    this.prev = { t, feet: { ...sample.feet }, onGround: sample.onGround, sneaking: sample.sneaking };
    if (out.length) {
      this.clean = false;
      for (const v of out) {
        v.at = t;
        this.violations.push(v);
        this.log(`physics violation: ${v.code} — ${v.message}`);
      }
      return { ok: false, ...out[0], all: out };
    }
    return { ok: true };
  }

  report() {
    const by = {};
    for (const v of this.violations) by[v.code] = (by[v.code] ?? 0) + 1;
    return { samples: this.samples, violations: this.violations.length, byCode: by, clean: this.violations.length === 0 };
  }
}
