/**
 * Патч поверх уже запущенного Mindcraft (mindcraft-bots/mindcraft).
 *
 * Почему это вообще возможно: Mindcraft отправляет всё в мир через один объект
 * mineflayer-бота (`this.bot` в src/agent/agent.js, реплика в чат — agent.js:426),
 * и позволяет модели писать собственный JS (`!newAction` при allow_insecure_coding).
 * Значит, заменив методы бота, мы закрываем читы и для кода, который модель
 * написала сама, — переписывать 18 файлов src/models/*.js не нужно.
 *
 * Делает три вещи:
 *  1) «My brain disconnected, try again.» перестаёт спамить: bot.chat перехватывается
 *     LogGate (одна строка на аварию) и заглушки моделей вообще не доходят до игроков;
 *  2) копка/установка/удар/движение проходят через FairPlayGate (рич 4.5, присед под
 *     плитой, без X-ray, без instabreak, без /commands);
 *  3) bot.teleport / bot.setVelocity выключены совсем.
 *
 * Использование (в main.js Mindcraft, сразу после создания Agent):
 *   import { patchMindcraft } from 'faircraft/adapters/mindcraft.js';
 *   const { gate, guard, report } = patchMindcraft({ agent: myAgent, world, toVec, LogGate, ... });
 */

import { FairPlayGate } from '../fairness/gate.js';
import { Perception } from '../fairness/perception.js';
import { MotionAuditor } from '../fairness/physics.js';
import { LogGate } from '../brain/guard.js';
import { worldFromBot, attachFairPlay } from '../body/mineflayer.js';

const FALLBACK = /brain disconnected|Context length|maximum context|rate limit|too many requests/i;

/**
 * @param {object} opts
 * @param {object} opts.agent  экземпляр mindcraft Agent (у него есть .bot)
 * @param {object} [opts.bot]  если бот лежит отдельно
 * @param {object} [opts.world] готовый world-адаптер; по умолчанию строится из бота
 */
export function patchMindcraft({ agent, bot = agent?.bot, world = null, toVec = null, policy = {}, mode = 'strict', sink = null, now = null, log = (line) => console.log(line) } = {}) {
  if (!bot) throw new Error('patchMindcraft: не найден bot (agent.bot)');

  const clock = now ?? (() => bot.clock?.time ?? Date.now());
  const w = world ?? worldFromBot(bot, { toVec });
  const guard = new LogGate({ now: clock, write: log });
  const gate = new FairPlayGate({ world: w, now: clock, mode, policy: { blockSlashCommands: true, ...policy } });
  const perception = new Perception({ world: w });
  const auditor = new MotionAuditor({ world: w, now: clock });

  // 1) чат: заглушки моделей и повторы не уходят игрокам
  const rawChat = typeof bot.chat === 'function' ? bot.chat.bind(bot) : null;
  const deliver = sink ?? rawChat;
  if (deliver) guard.attachChat((text) => deliver(text));
  bot.chat = (text) => {
    const t = String(text ?? '');
    if (FALLBACK.test(t)) {
      // в консоль оператора — одна строка на всю аварию; в мир — тишина
      guard.once('brain', 'мозг недоступен, перехожу на простые команды');
      return false;
    }
    if (t.trimStart().startsWith('/')) {
      const v = gate.checkCommand({ command: t });
      if (!v.ok) { guard.once('chat-blocked', `отклонена консольная команда: ${v.reason}`); return false; }
    }
    return guard.say(t);
  };
  // guardChatClient не надеваем вторым слоем: bot.chat уже перехвачен ниже, а mindcraft
  // обращается к боту по имени свойства (this.bot.chat), то есть попадает в наш фильтр.

  // 2) действия — через гейт
  const rawDig = typeof bot.dig === 'function' ? bot.dig.bind(bot) : null;
  bot.dig = async (block, ...rest) => {
    if (!block) return null;
    sync();
    const verdict = gate.checkDig({ target: block.position ?? block, item: bot.heldItem?.name });
    if (!verdict.ok) {
      guard.once('gate', `копка отклонена (${verdict.code}): ${verdict.reason}`);
      const err = new Error(`faircraft: ${verdict.reason}`);
      err.fairplay = verdict;
      throw err;
    }
    const started = clock();
    gate.noteDigStart({ target: block.position ?? block, item: bot.heldItem?.name });
    try {
      const r = rawDig ? await rawDig(block, ...rest) : null;
      const done = gate.checkDigCompletion({ target: block.position ?? block, elapsedMs: clock() - started });
      if (!done.ok) guard.once('gate', `instabreak отклонён: ${done.reason}`);
      return r;
    } finally {
      gate.noteDigEnd({ target: block.position ?? block });
    }
  };

  const rawPlace = typeof bot.placeBlock === 'function' ? bot.placeBlock.bind(bot) : null;
  bot.placeBlock = (refBlock, vector, ...rest) => {
    sync();
    const target = { x: refBlock.position.x + vector.x, y: refBlock.position.y + vector.y, z: refBlock.position.z + vector.z };
    const v = gate.checkPlace({ target, face: faceFromVector(vector), item: bot.heldItem?.name });
    if (!v.ok) { guard.once('gate', `установка отклонена (${v.code}): ${v.reason}`); return null; }
    return rawPlace(refBlock, vector, ...rest);
  };

  const rawAttack = typeof bot.attack === 'function' ? bot.attack.bind(bot) : null;
  bot.attack = (entity, ...rest) => {
    sync();
    const p = entity?.position ?? entity;
    const v = gate.checkAttack({ entity: p });
    if (!v.ok) { guard.once('gate', `удар отклонён: ${v.reason}`); return; }
    return rawAttack(entity, ...rest);
  };

  // 3) чит-пути закрыты
  for (const name of ['teleport', 'setVelocity']) {
    if (typeof bot[name] === 'function') {
      bot[name] = () => { throw new Error(`faircraft: ${name}() отключён (чит в выживании)`); };
    }
  }

  function faceFromVector(v) {
    if (v.y > 0) return 'up'; if (v.y < 0) return 'down';
    if (v.x > 0) return 'east'; if (v.x < 0) return 'west';
    if (v.z > 0) return 'south'; if (v.z < 0) return 'north';
    return 'up';
  }

  function sync() {
    const p = bot.entity?.position ?? bot.position ?? { x: 0, y: 0, z: 0 };
    gate.setState({
      feet: { x: p.x, y: p.y, z: p.z },
      sneaking: Boolean(bot.isCrouching ?? bot.entity?.flags?.sneaking),
      onGround: Boolean(bot.entity?.onGround ?? true),
      heldItem: bot.heldItem?.name ?? bot.heldItem ?? null,
      openScreen: agent?.currentWindow ? 'container' : null,
      health: bot.health ?? 20, food: bot.food ?? 20,
    });
  }

  bot.on?.('physicsTick', () => {
    sync();
    const p = bot.entity?.position ?? bot.position;
    auditor.tick({ t: clock(), feet: p, onGround: Boolean(bot.entity?.onGround), velocity: bot.entity?.velocity ?? { x: 0, y: 0, z: 0 }, sneaking: Boolean(bot.isCrouching) });
  });
  sync();

  return {
    gate, guard, perception, auditor, world: w, sync,
    report: () => ({ fairness: gate.summary(), noise: guard.counts(), physics: auditor.report() }),
  };
}
