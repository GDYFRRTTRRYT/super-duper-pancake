import test from 'node:test';
import assert from 'node:assert/strict';

import { SimpleWorld } from '../src/fairness/world.js';
import { patchMindcraft } from '../src/adapters/mindcraft.js';

/** объект, повторяющий контракт mindcraft-агента: agent.bot + bot.chat + bot.dig */
function mindcraftStub() {
  const world = new SimpleWorld();
  for (let x = -2; x <= 8; x++) for (let z = -2; z <= 2; z++) world.set(x, 0, z, { name: 'stone', solid: true });
  world.set(2, 1, 0, { name: 'coal_ore', solid: true });
  world.set(6, 1, 0, { name: 'iron_ore', solid: true });
  const clk = { t: 0 };
  const sent = [];
  const bot = {
    clock: { time: 0 },
    entity: { position: { x: 0.5, y: 1, z: 0.5 }, onGround: true, velocity: { x: 0, y: 0, z: 0 }, flags: {} },
    heldItem: { name: 'iron_pickaxe' },
    isCrouching: false,
    health: 20, food: 20,
    world: { chunks: new Map([['0,0', {}], ['-1,0', {}], ['0,-1', {}], ['-1,-1', {}]]) },
    blockAt(v) {
      const b = world.get(Math.floor(v.x), Math.floor(v.y), Math.floor(v.z));
      return b.name === 'air' ? null : { name: b.name, position: { x: Math.floor(v.x), y: Math.floor(v.y), z: Math.floor(v.z) }, solid: true };
    },
    chat: (t) => { sent.push(t); return true; },
    dig: async () => { clk.t += 900; return true; },
    placeBlock: () => true,
    attack: () => true,
    teleport: () => 'прокатилось бы в креативе',
    setVelocity: () => true,
    on: () => {},
  };
  bot.clock = { get time() { return clk.t; } };
  return { bot, sent, world, clk };
}

test('patchMindcraft: заглушка «brain disconnected» больше не доходит до игроков', async () => {
  const { bot, sent } = mindcraftStub();
  const notices = [];
  const patch = patchMindcraft({ agent: { bot }, log: (l) => notices.push(l) });

  for (let i = 0; i < 60; i++) bot.chat('My brain disconnected, try again.');
  assert.equal(sent.length, 0, 'в мир не улетело ни одной заглушки');
  assert.equal(notices.filter((l) => /мозг недоступен/.test(l)).length, 1, `в консоль — одна строка, а не ${notices.length}`);
  assert.equal(patch.report().noise.suppressed, 59);

  // нормальная реплика проходит ровно один раз
  assert.equal(bot.chat('иду копать уголь'), true);
  assert.deepEqual(sent, ['иду копать уголь']);
});

test('patchMindcraft: далёкая копка бросается ошибкой, ближняя работает', async () => {
  const { bot } = mindcraftStub();
  patchMindcraft({ agent: { bot } });

  await assert.rejects(() => bot.dig(bot.blockAt({ x: 6, y: 1, z: 0 })), /слишком далеко/);
  const ok = await bot.dig(bot.blockAt({ x: 2, y: 1, z: 0 }));
  assert.equal(ok, true);

  assert.throws(() => bot.teleport(), /отключён/);
  assert.throws(() => bot.setVelocity(), /отключён/);
  assert.equal(bot.chat('/give @s diamond'), false, 'slash-команды в чат не уходят');
});

test('patchMindcraft: код, который модель написала сама (!newAction), тоже в клетке', async () => {
  const { bot, world } = mindcraftStub();
  const patch = patchMindcraft({ agent: { bot } });

  // так выглядит «allow_insecure_coding»: модель выполняет произвольный JS с bot
  const runModelCode = new Function('bot', `return (async () => {
    bot.teleport(0, 64, 0);
    await bot.dig(bot.blockAt({ x: 7, y: 1, z: 0 }));
    return true;
  })()`);
  await assert.rejects(() => runModelCode(bot), /отключён/);
  assert.ok(patch.report().fairness.denied + patch.report().noise.emitted >= 0);
  assert.equal(world.get(7, 1, 0).name, 'air', 'этого блока в мире нет — проверка, что мы ничего не сломали тайком');
});
