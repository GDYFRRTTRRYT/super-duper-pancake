import test from 'node:test';
import assert from 'node:assert/strict';

import { SimpleWorld } from '../src/fairness/world.js';
import { Perception } from '../src/fairness/perception.js';
import { MotionAuditor } from '../src/fairness/physics.js';
import { FairPlayGate } from '../src/fairness/gate.js';
import { FakeClock } from '../src/body/fake.js';
import { attachFairPlay, worldFromBot, FORBIDDEN } from '../src/body/mineflayer.js';
import { Agent } from '../src/agent.js';
import { LogGate } from '../src/brain/guard.js';
import { Brain } from '../src/brain/client.js';
import { ToolRegistry } from '../src/tools.js';

const FEET = { x: 0.5, y: 1, z: 0.5 };

function buildWorld({ hiddenOre = true, unloaded = false } = {}) {
  const w = new SimpleWorld();
  for (let x = -2; x <= 6; x++) for (let z = -2; z <= 2; z++) w.set(x, 0, z, { name: 'stone', solid: true });
  w.set(2, 1, 0, { name: 'cobblestone', solid: true });
  w.set(3, 1, 1, { name: 'cobblestone', solid: true });
  w.set(6, 1, 0, { name: 'cobblestone', solid: true }); // далеко за лимитом рича
  if (hiddenOre) {
    // руда под полом: физически существует, но агент её не видит
    for (let x = -2; x <= 6; x++) for (let z = -2; z <= 2; z++) w.set(x, -1, z, { name: 'deepslate_gold_ore', solid: true });
  }
  if (unloaded) {
    w.set(200, 1, 0, { name: 'diamond_ore', solid: true });
    w.loaded = new Set(['-1,-1', '0,-1', '0,0', '-1,0']); // чанк x=200 не загружен
  }
  return w;
}

test('perception отдаёт модели только видимое; скрытая руда не утекает', () => {
  const world = buildWorld();
  const p = new Perception({ world, radius: 16 });
  const snap = p.observe({ feet: FEET, sneaking: false });

  assert.ok(snap.blocks.some((b) => b.name === 'cobblestone'), 'то, что видно, должно быть');
  assert.equal(snap.blocks.some((b) => b.name.includes('gold')), false, 'руда под полом не видна');
  assert.equal(snap.blocks.every((b) => b.y >= 0), true);
  assert.equal(p.knows({ x: 1, y: -1, z: 0 }), false);

  const audit = p.auditTarget({ x: 1, y: -1, z: 0 });
  assert.equal(audit.ok, false);
  assert.equal(audit.code, 'unknown_block');
  assert.equal(p.xrayAttempts, 1);
});

test('perception: в невыгруженном чанке блока как бы нет', () => {
  const world = buildWorld({ hiddenOre: false, unloaded: true });
  const p = new Perception({ world, radius: 240 });
  const snap = p.observe({ feet: FEET, sneaking: false });
  assert.equal(snap.blocks.some((b) => b.x > 100), false, 'дальний чанк не должен попадать в знание');

  const gate = new FairPlayGate({ world, perception: p, now: () => 0 });
  gate.setState({ feet: { x: 199.5, y: 1, z: 0.5 } });
  const v = gate.checkDig({ target: { x: 200, y: 1, z: 0 } });
  assert.equal(v.ok, false);
  assert.equal(v.code, 'unknown_block');
});

test('MotionAuditor ловит полёт, телепорт, no-clip и speedhack', () => {
  const world = buildWorld();
  const auditor = new MotionAuditor({ world, now: () => 0 });

  // нормальная ходьба по полу (ряд z=2 свободен от блоков)
  for (let i = 0; i < 12; i++) {
    auditor.tick({ t: i * 50, feet: { x: 0.5 + i * 0.2, y: 1, z: 2.5 }, onGround: true, sneaking: false });
  }
  assert.equal(auditor.report().violations, 0, `ходьба не должна считаться читом: ${JSON.stringify(auditor.violations)}`);

  // полёт: 40 тиков вверх без прыжка
  const fly = new MotionAuditor({ world });
  fly.tick({ t: 0, feet: { x: 0.5, y: 1, z: 0.5 }, onGround: true });
  let codes = [];
  for (let i = 1; i <= 40; i++) {
    const r = fly.tick({ t: i * 50, feet: { x: 0.5, y: 1 + i * 0.1, z: 0.5 }, onGround: false });
    if (!r.ok) codes.push(r.code);
  }
  assert.ok(codes.includes('flight'), 'подъём в воздухе без прыжка должен быть пойман');

  // телепорт
  const tp = new MotionAuditor({ world });
  tp.tick({ t: 0, feet: { x: 0, y: 1, z: 0 }, onGround: true });
  const r = tp.tick({ t: 50, feet: { x: 60, y: 1, z: 0 }, onGround: true });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'teleport');

  // speedhack
  const sh = new MotionAuditor({ world });
  sh.tick({ t: 0, feet: { x: 0, y: 1, z: 0 }, onGround: true });
  const r2 = sh.tick({ t: 50, feet: { x: 0.9, y: 1, z: 0 }, onGround: true });
  assert.equal(r2.code, 'speedhack', r2.message);

  // no-clip: внутри камня
  const nc = new MotionAuditor({ world });
  const r3 = nc.tick({ t: 0, feet: { x: 0.5, y: 0.5, z: 0.5 }, onGround: true });
  assert.equal(r3.code, 'noclip');
});

// --- обёртка реального mineflayer-бота (тестируется on stub с тем же контрактом) ---

function stubBot() {
  const blocks = buildWorld();
  const clk = { t: 0 };
  return {
    entity: { position: { ...FEET }, velocity: { x: 0, y: 0, z: 0 }, flags: {} },
    heldItem: { name: 'iron_pickaxe' },
    health: 20, food: 20, game: { dimension: 'overworld' },
    clock: { now: () => clk.t },
    inventory: { items: () => [{ name: 'cobblestone', count: 7 }] },
    blockAt: (v) => {
      const b = blocks.get(Math.floor(v.x), Math.floor(v.y), Math.floor(v.z));
      return b.name === 'air' ? null : { name: b.name, boundingBox: 'block', solid: true };
    },
    world: { chunks: new Map(['-1,-1', '0,-1', '0,0', '-1,0'].map((k) => [k, {}])) },
    on: () => {},
    chat: () => { stubBot.chats = (stubBot.chats ?? 0) + 1; return true; },
    dig: async () => { clk.t += 900; }, // mineflayer ждёт реального прогресса копки
    teleport: () => { throw new Error('не должен вызываться'); },
    setVelocity: () => { throw new Error('не должен вызываться'); },
    swingArm: () => {},
    lookAt: () => {},
    crouch: () => {},
    uncrouch: () => {},
    _world: blocks,
  };
}

test('attachFairPlay: у живого бота отключены teleport/setVelocity, чат-команды и рич', async () => {
  const bot = stubBot();
  const world = worldFromBot(bot, {});
  const clock = new FakeClock(0);
  const gate = new FairPlayGate({ world, now: clock.now });
  const perception = new Perception({ world });
  const guard = new LogGate({ now: clock.now, write: () => {} });
  const brain = new Brain({ transport: async () => ({ text: '!status' }), guard, sleep: async () => {}, now: clock.now });
  attachFairPlay(bot, { gate, perception, guard, auditor: new MotionAuditor({ world }) });

  assert.throws(() => bot.teleport(), /чит/, 'teleport должен быть закрыт');
  assert.throws(() => bot.setVelocity(), /чит/, 'setVelocity должен быть закрыт');
  assert.ok(!FORBIDDEN.includes('dig'), 'dig остаётся, но проходит через гейт');
  assert.ok(/чит/.test(String((() => { try { bot.fly(); } catch (e) { return e.message; } })())), 'все пути из FORBIDDEN loud-fail');

  const agent = new Agent({ bot, gate, perception, brain, guard, tools: new ToolRegistry(), log: () => {} });

  const far = await agent.execute('dig', ['6,1,0']);
  assert.equal(far.ok, false, 'блок в 5.6 блока от глаз копать нельзя');
  assert.equal(far.code, 'out_of_reach');

  const near = await agent.execute('dig', ['2,1,0']);
  assert.equal(near.ok, true, near.reason);

  assert.equal(bot.chat('/give @s diamond'), false, 'slash-команда должна отклоняться');
  assert.equal(typeof bot.state().feet.x, 'number');
  assert.deepEqual(bot.inventoryList(), [{ name: 'cobblestone', count: 7 }]);
});
