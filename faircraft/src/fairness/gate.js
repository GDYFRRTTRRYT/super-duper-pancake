/**
 * FairPlayGate — единственная дверь между «мозгом» и телом.
 *
 * Любое действие (копать, ставить, бить, идти) сначала проходит здесь.
 * Если действие незаконно для ванильного выживания, оно НЕ отправляется
 * на сервер, а возвращается модели как обучаемый отказ: { ok:false, code, reason, fix }.
 * Модель видит причину и может сделать легально (например, присесть) —
 * поэтому «умный» агент не превращается в «читающий» агент.
 */

import { VANILLA, minDigTicks, digProfile } from './rules.js';
import { bestReach, fits, eyePos, playerAabb, insideSolid, key } from './world.js';

const SCREENS_BLOCKING_DIG = new Set(['inventory', 'crafting', 'container', 'chest', 'furnace', 'anvil', 'enchanting_table']);

export const CODES = {
  out_of_reach: 'reach',
  no_line_of_sight: 'xray',
  no_exposed_face: 'xray',
  must_crouch: 'physics',
  inside_block: 'noclip',
  unknown_block: 'xray',
  unbreakable: 'creative_only',
  instabreak: 'instant_break',
  no_dig_progress: 'packet_order',
  screen_open: 'inventory_mining',
  teleport: 'teleport',
  command: 'console',
  inside_player: 'physics',
  wrong_tool: 'waste',
  not_your_hand: 'item',
};

export class FairPlayGate {
  constructor({
    world,
    rules = VANILLA,
    perception = null,
    policy = {},
    mode = 'strict',
    now = () => Date.now(),
    log = () => {},
  } = {}) {
    if (!world) throw new Error('FairPlayGate требует world (SimpleWorld или обёртку mineflayer)');
    this.world = world;
    this.rules = rules;
    this.perception = perception;
    this.now = now;
    this.log = log;
    this.mode = mode; // 'strict' — блокировать, 'audit' — пускать и писать в отчёт
    this.policy = {
      allowScreensWhileDigging: false,
      blockSlashCommands: true,
      requireDigProgress: true,
      /** движение доступно телу (автономии): тогда подсказка «подойду сам», иначе «выбери ближе» */
      approachAllowed: true,
      ...policy,
    };
    this.state = {
      feet: { x: 0, y: 0, z: 0 },
      sneaking: false, sprinting: false, onGround: true,
      velocity: { x: 0, y: 0, z: 0 },
      openScreen: null, heldItem: null, dead: false, dimension: 'overworld',
    };
    this.digs = new Map();
    this.stats = { allowed: 0, denied: 0, byCode: {}, violations: [] };
  }

  setState(patch) {
    Object.assign(this.state, patch);
    return this;
  }

  /** вызывается телом в момент, когда игрок реально начал долбить блок */
  noteDigStart({ target, item = this.state.heldItem }) {
    const block = this.world.get(target.x, target.y, target.z);
    this.digs.set(key(target.x, target.y, target.z), { start: this.now(), item, block: block.name });
    return this;
  }

  noteDigEnd({ target }) {
    this.digs.delete(key(target.x, target.y, target.z));
    return this;
  }

  _deny(code, reason, extra = {}) {
    const cheat = CODES[code] ?? 'unknown';
    this.stats.denied++;
    this.stats.byCode[code] = (this.stats.byCode[code] ?? 0) + 1;
    const verdict = { ok: this.mode === 'audit', code, cheat, reason, ...extra };
    if (this.mode === 'audit') verdict.auditOnly = true;
    // лента отказов для интерфейса/логов (в чат не идёт)
    this.denials ??= [];
    this.denials.push({ at: this.now(), code, cheat, reason, raw: extra.command ?? extra.raw ?? null, action: extra.action ?? null });
    if (this.denials.length > 200) this.denials.splice(0, this.denials.length - 200);
    if (verdict.ok || this.mode === 'audit') this.stats.violations.push({ code, cheat, reason, at: this.now(), wouldDeny: this.mode === 'audit' });
    return verdict;
  }

  _allow(extra = {}) {
    this.stats.allowed++;
    return { ok: true, code: null, reason: null, ...extra };
  }

  /**
   * Общая проверка позы. Критерий — не «голова в блоке», а «даже в приседе не пролезает»:
   * под верхней плитой голова у игрока законно пересекает блок (1.8 > зазора 1.5),
   * и ваниль в такой ситуации сама включает присед — см. checkDig про must_crouch.
   */
  checkPosture() {
    const { feet, sneaking } = this.state;
    if (!fits(this.world, feet, true)) {
      return this._deny('inside_block',
        'хитбокс не помещается даже в приседе — тело пересекается с блоками (no-clip)',
        { fix: 'выйти из блока обычным шагом (goto), не телепортом и не packet-обманкой' });
    }
    if (!sneaking && fits(this.world, feet, true) && !fits(this.world, feet, false) && !this.#crouchHintShown(feet)) {
      return { ok: true, crouchRequired: true };
    }
    return { ok: true };
  }

  #crouchHintShown() { return false; }

  /**
   * Проверка копки. Ситуация из задачи: голова в блоке (низ открыт, встать нельзя) —
   * значит клиент обязан быть в приседе, и достать можно только от глаз 1.27.
   */
  checkDig({ target, elapsedMs = null, item = this.state.heldItem, allowStandingCheat = false }) {
    const posture = this.checkPosture();
    if (!posture.ok) return posture;

    const { feet, sneaking, openScreen } = this.state;

    if (!allowStandingCheat && !sneaking && !fits(this.world, feet, false)) {
      return this._deny('must_crouch',
        'встать нельзя: блок над головой. Ваниль в такой позе автоматически крадет присед (глаза на 1.27), ' +
        'поэтому копать без shift — чит.',
        { fix: 'bot.crouch() → повторить dig → bot.uncrouch()', eyeHeight: this.rules.player.eyeSneaking });
    }

    if (openScreen && SCREENS_BLOCKING_DIG.has(openScreen) && !this.policy.allowScreensWhileDigging) {
      return this._deny('screen_open',
        `с открытым экраном «${openScreen}» копать нельзя (запрещено с 1.20.5)`,
        { fix: 'закрыть инвентарь (bot.closeWindow? / ESC) и копать с пустыми руками-окном' });
    }

    const block = this.world.get(target.x, target.y, target.z);
    if (block.name === 'air') return this._deny('unknown_block', `в клетке ${key(target.x, target.y, target.z)} нет блока`);

    if (this.perception && !this.perception.knows(target)) {
      return this._deny('unknown_block',
        `блок ${key(target.x, target.y, target.z)} не попал в поле зрения — агент не может его «знать»`,
        { fix: 'подойти/посмотреть (look + scan), чтобы блок стал видимым' });
    }

    const reach = bestReach(this.world, {
      feet, sneaking, target, maxDistance: this.rules.reach.block,
    });
    if (!reach.ok) {
      if (reach.code === 'out_of_reach') {
        return this._deny('out_of_reach',
          `${reach.reason} (лимит выживания ${this.rules.reach.block} блока от глаз)`,
          {
            distance: +reach.distance.toFixed(3),
            fix: this.policy.approachAllowed
              ? 'тело подойдёт к этой видимой цели само, команда движения тебе не нужна'
              : 'выбери цель ближе: ходить за блоками нельзя',
          });
      }
      return this._deny(reach.code, reach.reason, { fix: 'выбрать блок с открытой гранью или обойти препятствие' });
    }

    if (VANILLA.dig.unbreakable.has(String(block.name).replace(/^minecraft:/, ''))) {
      return this._deny('unbreakable', `${block.name} в выживании не ломается вообще (bedrock / barrier / command_block)`,
        { fix: 'обойти этот блок' });
    }

    const profile = digProfile({ block: block.name, item, customHardness: block.hardness });
    const need = minDigTicks({ block: block.name, item, customHardness: block.hardness });
    const minMs = Number.isFinite(need) ? need * this.rules.tickMs * this.rules.dig.latencyTolerance : null;

    const warn = (!profile.harvestable && profile.required)
      ? `инструмент уровня ниже «${profile.required}» — блок сломается, но дроп потеряется`
      : null;

    return this._allow({
      face: reach.face, distance: +reach.dist.toFixed(3), ticks: Number.isFinite(need) ? need : null,
      minMs: minMs == null ? null : Math.round(minMs), tool: profile.correct ? item : null, warn,
    });
  }

  /**
   * Проверка *завершения* копки: сколько реально времени прошло с noteDigStart.
   * Ломание быстрее теоретического минимума = instabreak/quickdig, его ловит GrimAC.
   */
  checkDigCompletion({ target, elapsedMs = null }) {
    const k = key(target.x, target.y, target.z);
    const started = this.digs.get(k);
    if (this.policy.requireDigProgress && elapsedMs == null && !started) {
      return this._deny('no_dig_progress',
        'блок исчез без сеанса копки — значит пакет был подменён (packet-order cheat)',
        { fix: 'bot.dig(block): он сам держит прогресс и шлёт свинги' });
    }
    const elapsed = elapsedMs ?? (started ? this.now() - started.start : null);
    if (elapsed == null) return this._allow({});

    const block = this.world.get(target.x, target.y, target.z);
    const name = block.name === 'air' ? started?.block ?? 'stone' : block.name;
    const need = minDigTicks({ block: name, item: started?.item, });
    if (!Number.isFinite(need)) return this._allow({});
    const minMs = need * this.rules.tickMs * this.rules.dig.latencyTolerance;
    if (elapsed < minMs) {
      return this._deny('instabreak',
        `${name} сломан за ${Math.round(elapsed)} мс, минимум ${Math.round(minMs)} мс (${need} тиков) — instabreak`,
        { fix: 'вести копку до полного прогресса, не дёргая progress-обманки', minMs: Math.round(minMs), ticks: need });
    }
    return this._allow({ elapsed: Math.round(elapsed), minMs: Math.round(minMs) });
  }

  checkPlace({ target, face = 'up', item = this.state.heldItem }) {
    const posture = this.checkPosture();
    if (!posture.ok) return posture;
    const { feet, sneaking } = this.state;
    const box = playerAabb(feet, sneaking);
    if (target.x + 1 > box.min.x && target.x < box.max.x &&
      target.y + 1 > box.min.y && target.y < box.max.y &&
      target.z + 1 > box.min.z && target.z < box.max.z) {
      return this._deny('inside_player', 'нельзя поставить блок внутрь собственного хитбокса',
        { fix: 'встать/отойти, потом ставить' });
    }
    const reach = bestReach(this.world, { feet, sneaking, target, maxDistance: this.rules.reach.block });
    if (!reach.ok) return this._deny(reach.code, reach.reason, { fix: 'подойти ближе' });
    if (!item) return this._deny('not_your_hand', 'в руке нет блока для установки', { fix: 'bot.townItemToHand / hotbar select' });
    return this._allow({ face });
  }

  checkAttack({ entity }) {
    const posture = this.checkPosture();
    if (!posture.ok) return posture;
    const eye = eyePos(this.state.feet, this.state.sneaking);
    const dist = Math.hypot(eye.x - entity.x, eye.y - (entity.y ?? eye.y), eye.z - entity.z);
    const max = this.rules.reach.entity;
    if (dist > max + this.rules.reach.tolerance) {
      return this._deny('out_of_reach', `удар по сущности на ${dist.toFixed(2)} блоков, лимит ${max}`,
        { distance: +dist.toFixed(3), fix: 'подойти вплотную' });
    }
    return this._allow({ distance: +dist.toFixed(3) });
  }

  /** движение/команды: телепорт, /fly, /give и т.п. — запрещены на уровне API */
  checkMove({ to = null, mode = 'walk' }) {
    if (mode === 'teleport') {
      return this._deny('teleport', 'телепорт в выживании недоступен (и мгновенно ловится античитом)',
        { fix: 'идти ногами: goto/goal через pathfinder' });
    }
    if (to) {
      const dx = to.x - this.state.feet.x, dy = to.y - this.state.feet.y, dz = to.z - this.state.feet.z;
      const jump = Math.hypot(dx, dy, dz);
      if (jump > this.rules.motion.teleportJump && mode !== 'respawn') {
        return this._deny('teleport', `прыжок на ${jump.toFixed(1)} блока за один тик`, { fix: 'идти пешком' });
      }
    }
    return this._allow({});
  }

  checkCommand({ command }) {
    const cmd = String(command || '').trim();
    if (this.policy.blockSlashCommands && (cmd.startsWith('/') || /^(tp|give|setblock|fill|fly|gamemode|kill|effect|time|weather)\b/.test(cmd))) {
      return this._deny('command', `команда «${cmd.slice(0, 40)}» — это консоль оператора, не игра`,
        { fix: 'делать действие руками: dig/place/craft/move' });
    }
    return this._allow({});
  }

  summary() {
    const total = this.stats.allowed + this.stats.denied;
    return {
      total,
      allowed: this.stats.allowed,
      denied: this.stats.denied,
      denyRate: total ? +(this.stats.denied / total).toFixed(3) : 0,
      byCode: { ...this.stats.byCode },
      top: Object.entries(this.stats.byCode).sort((a, b) => b[1] - a[1]).slice(0, 5),
    };
  }
}
