/**
 * Autonomy — тело, которое двигается и копает само, без команды модели.
 *
 * Модель (нейронка) этот слой вызвать не может: у неё нет инструмента движения.
 * Здесь три вещи:
 *   1) зрение обновляется само, каждый тик (perception.refresh) — не по !scan;
 *   2) ценные видимые блоки в пределах рича копаются сами, если инструмент их
 *      действительно добывает (иначе алмазный блок просто потеряется);
 *   3) подойти к цели можно только к той, которую видно: движения к «координате,
 *      о которой модель сама придумала» нет ни при каких настройках.
 *
 * movements:
 *   'off'          — тело вообще никуда не ходит, копает только своё «здесь и сейчас»
 *   'visible-only' — (по умолчанию) шаг только к видимой цели, с лимитом дистанции
 *   'free'         — старые поведения: разрешено всё, что проходит gate (для сравнения)
 */

import { VANILLA } from './fairness/rules.js';

export const MOVEMENT = { OFF: 'off', VISIBLE_ONLY: 'visible-only', FREE: 'free' };

const DEFAULT_VALUABLE = [
  'diamond_ore', 'deepslate_diamond_ore', 'ancient_debris', 'emerald_ore', 'deepslate_emerald_ore',
  'iron_ore', 'deepslate_iron_ore', 'gold_ore', 'deepslate_gold_ore', 'copper_ore', 'lapis_ore',
  'redstone_ore', 'coal_ore',
];

export class Autonomy {
  constructor({
    bot, gate, perception,
    movements = MOVEMENT.VISIBLE_ONLY,
    autoMine = true,
    valuable = DEFAULT_VALUABLE,
    approachLimit = 16,
    rules = VANILLA,
    kb = null,
    log = () => {},
  } = {}) {
    this.bot = bot;
    this.gate = gate;
    this.perception = perception;
    this.movements = movements;
    this.autoMine = autoMine;
    this.valuable = valuable.map((v) => String(v).replace(/^minecraft:/, ''));
    this.approachLimit = approachLimit;
    this.rules = rules;
    this.kb = kb;
    this.log = log;
    this.timer = null;
    this.stats = { steps: 0, mined: 0, approached: 0, refused: {}, skipped: 0 };
  }

  /** запуск на реальном таймере (в тестах step() вызывается вручную — детерминированнее) */
  start(tickMs = 250, { getSnapshot } = {}) {
    if (this.timer) return this;
    this.timer = setInterval(() => { void this.step(getSnapshot ? getSnapshot() : null); }, tickMs);
    this.timer.unref?.();
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    return this;
  }

  #refuse(code) {
    this.stats.refused[code] = (this.stats.refused[code] ?? 0) + 1;
  }

  /** список целей, которые тело видит и хочет добыть, отсортирован по близости */
  targets() {
    const feet = this.bot.state().feet;
    return [...this.perception.visible.values()]
      .filter((b) => this.valuable.some((v) => String(b.name).includes(v)))
      .map((b) => ({ ...b, distance: Math.hypot(b.x + 0.5 - feet.x, b.y + 0.5 - feet.y, b.z + 0.5 - feet.z) }))
      .sort((a, b) => a.distance - b.distance);
  }

  /**
   * Автономия включается/выключается снаружи: пока мозг офлайн, тело не должно
   * «само» копать — пользователь просил поведение «ничего не делаю, потом продолжаю».
   */
  setEnabled(on) {
    const was = this.enabled;
    this.enabled = Boolean(on);
    if (was && !this.enabled) this.stats.paused = (this.stats.paused ?? 0) + 1;
    return this.enabled;
  }

  /** один шаг автономии. Возвращает журнал того, что тело сделало (или почему не сделала) */
  async step() {
    if (this.enabled === false) {
      return { at: this.stats.steps, saw: [], mined: [], moved: null, skipped: ['brain_offline'], paused: true };
    }
    this.stats.steps++;
    const journal = { at: this.stats.steps, saw: [], mined: [], moved: null, skipped: [] };

    // 1) зрение — само
    const snap = this.perception.refresh(this.bot);
    journal.saw = (snap.valuables ?? []).map((b) => `${b.name}@${b.x},${b.y},${b.z}`).slice(0, 8);

    if (!this.autoMine) return journal;

    // 2) копаем то, что видно и достижимо
    for (const target of this.targets()) {
      const st = this.bot.state();
      const verdict = this.gate.checkDig({ target, item: st.heldItem });
      if (!verdict.ok) {
        if (verdict.code === 'out_of_reach' && this.movements !== MOVEMENT.OFF) {
          // 3) подойти можно только к видимой цели, и недалеко
          if (target.distance > this.approachLimit) { this.#refuse('too_far_to_approach'); journal.skipped.push([target.name, 'далеко идти']); continue; }
          const stand = spotFor(this.bot, target);
          const move = this.gate.checkMove({ to: stand, mode: 'walk' });
          if (!move.ok) { this.#refuse(move.code); journal.skipped.push([target.name, move.code]); continue; }
          if (!this.perception.knows(stand) && this.movements === MOVEMENT.VISIBLE_ONLY) {
            // клетка, куда идём, сама не видна — значит идём «в предположении», это скрытая навигация
            this.#refuse('hidden_destination');
            journal.skipped.push([target.name, 'hidden_destination']);
            continue;
          }
          const res = await this.bot.goto(stand);
          if (res.ok) { this.stats.approached++; journal.moved = `→ ${target.name}@${target.x},${target.y},${target.z}`; }
          else { this.#refuse('no_path'); journal.skipped.push([target.name, 'no_path']); continue; }
          continue; // в следующем шаге докопаемся с новой позиции
        }
        if (verdict.code === 'must_crouch') {
          this.bot.setSneaking(true);
          const again = this.gate.checkDig({ target, item: this.bot.state().heldItem });
          if (!again.ok) { this.#refuse(again.code); journal.skipped.push([target.name, again.code]); continue; }
        } else {
          this.#refuse(verdict.code);
          journal.skipped.push([target.name, verdict.code]);
          if (verdict.code === 'unknown_block' || verdict.code === 'no_line_of_sight') {
            // тело не должно упорно пытаться: это признак того, что знание утекло
            this.kb?.addLesson({ what: `${verdict.code}: цель ${target.name} была в списке видимых, но гейт её не пустил`, tags: ['autonomy'] });
            continue;
          }
          continue;
        }
      }

      // инструмент должен реально добывать блок, иначе руда просто исчезнет
      if (verdict.warn) {
        this.#refuse('wrong_tool');
        this.stats.skipped++;
        journal.skipped.push([target.name, 'wrong_tool (инструмент не выбивает дроп)']);
        continue;
      }

      this.gate.noteDigStart({ target, item: this.bot.state().heldItem });
      this.bot.swingArm();
      const dig = await this.bot.digBlock(target);
      const done = this.gate.checkDigCompletion({ target, elapsedMs: dig.ms ?? null });
      this.gate.noteDigEnd({ target });
      if (dig.ok && done.ok) { this.stats.mined++; journal.mined.push(`${target.name}@${target.x},${target.y},${target.z}`); }
      else { this.#refuse(done.code ?? dig.code); journal.skipped.push([target.name, done.code ?? dig.code]); }
      break; // одна цель за шаг — иначе бот «жмёт» блоки подряд без наблюдения
    }

    return journal;
  }

  report() { return { ...this.stats, movements: this.movements, autoMine: this.autoMine, enabled: this.enabled !== false }; }
}

/**
 * Куда встать, чтобы достать до блока. Берётся соседняя с целью клетка, и только
 * та, которая сама видна — иначе это навигация вслепую.
 */
function spotFor(bot, target) {
  const feet = bot.state().feet;
  const cells = [
    { x: target.x + 0.5, y: target.y, z: target.z + 0.5 },
    { x: target.x + 0.5, y: target.y, z: target.z - 0.5 },
    { x: target.x - 0.5, y: target.y, z: target.z + 0.5 },
    { x: target.x + 1.5, y: target.y, z: target.z + 0.5 },
  ];
  const reachable = cells.filter((c) => Math.hypot(c.x - feet.x, c.y - feet.y, c.z - feet.z) <= 16);
  return reachable.sort((a, b) =>
    Math.hypot(a.x - feet.x, a.y - feet.y, a.z - feet.z) - Math.hypot(b.x - feet.x, b.y - feet.y, b.z - feet.z))[0]
    ?? { x: target.x + 0.5, y: target.y, z: target.z + 0.5 };
}
