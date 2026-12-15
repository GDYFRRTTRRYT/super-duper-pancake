/**
 * Регрессия «намного умнее в офлайне»: вторичный интеллект обязан
 *  · достраивать мысленный чертёж до конца (голограмма = реальность),
 *  · уворачиваться от сосульки/лавы/крипера только легальными движениями,
 *  · не выдумывать рецепты и не молчать о тупике,
 *  · не писать в чат шум про обрыв связи.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createStack } from '../src/index.js';
import { createFakeBot, FakeClock } from '../src/body/fake.js';
import { SimpleWorld } from '../src/fairness/world.js';

const downBrain = { transport: async () => { throw new Error('brain down'); } };

function rig({ world, feet, inventory = [], heldItem = 'iron_pickaxe', entities = [], time = 6000, opts = {} } = {}) {
  const w = world ?? (() => {
    const x = new SimpleWorld();
    for (let i = -2; i <= 9; i++) for (let j = -2; j <= 9; j++) x.set(i, 63, j, { name: 'stone', solid: true });
    return x;
  })();
  const bot = createFakeBot({ world: w, feet, heldItem, inventory, clock: new FakeClock(0) });
  bot.entities = entities;
  bot.time = () => time;
  const stack = createStack({
    world: w, bot, version: '1.21.6', language: 'ru', search: false, log: () => {}, ...downBrain,
    secondary: { maxSteps: 90, ...opts },
  });
  return { stack, bot, world: w, secondary: stack.secondary };
}

test('нора: голограмма и мир сходятся, чертёж достроен', async () => {
  const { stack, bot, world, secondary } = rig({
    feet: { x: 4.5, y: 64, z: 4.5 },
    inventory: [{ name: 'dirt', count: 80 }],
  });
  const r = await stack.agent.runGoal('построй нору', { maxIterations: 2 });
  assert.match(String(r.outcome), /secondary-done|done/, JSON.stringify(r).slice(0, 240));
  assert.ok(secondary.stats.built >= 5, `поставлено ${secondary.stats.built} блоков`);

  const bp = secondary.holo.blueprint('shelter', { at: bot.state().feet, size: 3 });
  const diff = stack.holo.diff(bp, world);
  assert.ok(diff.progress >= 0.6, `чертёж достроен лишь на ${Math.round(diff.progress * 100)}%`);
  assert.ok(diff.placed >= 5);
  for (const c of bp.cells.filter((x) => x.item !== 'air')) {
    const real = world.get(c.x, c.y, c.z);
    if (real && real.name !== 'air') assert.equal(real.name, c.item, `клетка ${c.x},${c.y},${c.z}: ждали ${c.item}, лежит ${real.name}`);
  }
  assert.ok(secondary.thoughts.length >= 3, 'думал вслух');
  assert.equal(bot.chatLog.length, 0, 'в чате — ни слова про обрыв');
  assert.equal((stack.gate.denials ?? []).filter((d) => /teleport|noclip|instant|x_ray/.test(String(d.cheat))).length, 0);
});

test('сосулька: шаг в сторону вместо стояния под каплей', async () => {
  const w = new SimpleWorld();
  for (let x = -2; x <= 9; x++) for (let z = -2; z <= 9; z++) w.set(x, 63, z, { name: 'stone', solid: true });
  w.set(4, 66, 4, { name: 'dripstone_block', solid: true });
  w.set(4, 67, 4, { name: 'pointed_dripstone', solid: true });
  const { bot, secondary, stack } = rig({ world: w, feet: { x: 4.5, y: 64, z: 4.5 }, inventory: [{ name: 'dirt', count: 40 }] });
  const r = await stack.agent.runGoal('построй нору', { maxIterations: 2 });
  const dodges = r.results?.[0]?.did?.filter((d) => /отход|шаг|step_aside|ушёл|вышел/i.test(String(d))) ?? [];
  assert.ok(secondary.stats.dodges >= 1, `рефлексов не было: ${JSON.stringify(secondary.report()).slice(0, 300)}`);
  const moved = Math.hypot(bot.state().feet.x - 4.5, bot.state().feet.z - 4.5);
  assert.ok(moved >= 0.9 || secondary.stats.built >= 4, `тело не ушло и ничего не построило: ${JSON.stringify(bot.state().feet)}`);
  const illegal = (stack.gate.denials ?? []).filter((d) => /teleport|noclip/.test(String(d.cheat)));
  assert.equal(illegal.length, 0, JSON.stringify(illegal));
});

test('лава: не копает блок, под которым лава, и честно объясняет отказ', async () => {
  const w = new SimpleWorld();
  for (let x = -2; x <= 10; x++) for (let z = -2; z <= 10; z++) w.set(x, 63, z, { name: 'stone', solid: true });
  for (const [x, z] of [[6, 4], [7, 4], [6, 5], [7, 5]]) w.set(x, 63, z, { name: 'lava', solid: false });
  w.set(6, 64, 4, { name: 'coal_ore', solid: true });   // руда ровно над лавой
  const { stack, bot, secondary } = rig({ world: w, feet: { x: 4.5, y: 64, z: 4.5 }, inventory: [{ name: 'cobblestone', count: 8 }] });
  const r = await stack.agent.runGoal('добудь 1 coal_ore', { maxIterations: 2 });
  const lavaDigs = (bot.actions ?? []).filter((a) => a.type === 'dig' && w.get(a.target.x, a.target.y - 1, a.target.z)?.name === 'lava');
  assert.equal(lavaDigs.length, 0, `копка над лавой: ${JSON.stringify(lavaDigs)}`);
  assert.equal(bot.count('coal_ore'), 0, 'и добычи над лавой тоже не было');
  assert.notEqual(r.outcome, 'secondary-done', 'цель не достижима безопасно — это не «готово»');
  const reason = String(secondary.last?.reason ?? r.outcome);
  assert.match(reason, /опасно|лава|моб|нельзя|не вижу/i, reason);
  const feet = bot.state().feet;
  assert.notEqual(w.get(Math.floor(feet.x), Math.floor(feet.y) - 1, Math.floor(feet.z))?.name, 'lava', 'и не встал над лавой');
});

test('крипер: отход, а не телепорт и не стойко под удар', async () => {
  const w = new SimpleWorld();
  for (let x = -4; x <= 12; x++) for (let z = -4; z <= 12; z++) w.set(x, 63, z, { name: 'stone', solid: true });
  w.set(6, 64, 2, { name: 'iron_ore', solid: true });
  const { stack, bot, secondary } = rig({
    world: w, feet: { x: 4.5, y: 64, z: 2.5 }, inventory: [{ name: 'dirt', count: 20 }],
    entities: [{ name: 'creeper', x: 5, y: 64, z: 2.5, health: 20 }],
  });
  const r = await stack.agent.runGoal('добудь 1 iron_ore', { maxIterations: 2 });
  const d = Math.hypot(bot.state().feet.x - 5, bot.state().feet.z - 2.5);
  assert.ok(d >= 2 || String(r.outcome).includes('blocked'), `остался вплотную к криперу и не остановился: ${d.toFixed(2)} / ${r.outcome}`);
  assert.ok(secondary.stats.dodges >= 1, JSON.stringify(secondary.report()));
  const gotoCheats = (stack.gate.denials ?? []).filter((x) => /teleport/.test(String(x.cheat)));
  assert.equal(gotoCheats.length, 0, 'отход только шагом через gate.checkMove');
});

test('еда: голодный агент сначала ест, потом копать', async () => {
  const w = new SimpleWorld();
  for (let x = -2; x <= 8; x++) for (let z = -2; z <= 8; z++) w.set(x, 63, z, { name: 'stone', solid: true });
  w.set(4, 64, 2, { name: 'coal_ore', solid: true });
  const { stack, bot, secondary } = rig({ world: w, feet: { x: 3.5, y: 64, z: 2.5 }, inventory: [{ name: 'bread', count: 3 }, { name: 'cobblestone', count: 4 }] });
  bot.set({ food: 4, health: 12 });
  await stack.agent.runGoal('добудь 1 coal_ore', { maxIterations: 2 });
  assert.ok(secondary.stats.ate >= 1, `не поел при еде 4: ${JSON.stringify(secondary.report()).slice(0, 200)}`);
  assert.ok(bot.state().food > 4, 'еда реально подняла сытость');
});

test('нет предмета в цели — честный ответ, а не выдумка', async () => {
  const { stack, bot, secondary } = rig({ feet: { x: 2.5, y: 64, z: 2.5 }, inventory: [{ name: 'dirt', count: 20 }] });
  const r = await stack.agent.runGoal('добудь 3 unicorn_horn', { maxIterations: 2 });
  assert.match(String(r.outcome), /blocked|nothing-to-do/, JSON.stringify(r).slice(0, 200));
  assert.ok((secondary.last?.reason ?? secondary.last?.outcome), 'причина должна быть названа');
  assert.equal(bot.count('unicorn_horn'), 0);
  const fake = (bot.actions ?? []).filter((a) => a.type === 'craft' && /unicorn/.test(String(a.item)));
  assert.equal(fake.length, 0, 'крафт несуществующего предмета невозможен');

});

test('память: старое наблюдение превращается в гипотезу, а не в знание', async () => {
  const w = new SimpleWorld();
  for (let x = -2; x <= 8; x++) for (let z = -2; z <= 8; z++) w.set(x, 63, z, { name: 'stone', solid: true });
  w.set(4, 64, 4, { name: 'gold_ore', solid: true });
  const { stack } = rig({ world: w, feet: { x: 0.5, y: 64, z: 0.5 }, inventory: [{ name: 'dirt', count: 20 }] });
  await stack.agent.observe();
  const cell = stack.holo.cells.get('4,64,4');
  assert.ok(cell, 'увиденное попало в голограмму');
  const before = cell.conf;
  stack.holo.clock = { now: () => cell.seenAt + 400_000 };
  stack.holo.prune({ now: cell.seenAt + 400_000 });
  const after = stack.holo.cells.get('4,64,4')?.conf ?? 0;
  assert.ok(after < before, `уверенность должна падать со временем: ${before} → ${after}`);
  const prompt = stack.holo.renderPrompt({ levels: 2, span: 4 });
  assert.match(prompt, /голограмма/);
  assert.ok(stack.holo.hologram({ levels: 2, span: 4, center: { x: 4, y: 64, z: 4 }, down: 1 }).includes('?') || after === 0, 'слабая память рисуется как гипотеза (?)');
});
