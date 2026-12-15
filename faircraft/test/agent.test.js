import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createStack, SimpleWorld, FakeClock, createFakeBot, Session, KnowledgeBase } from '../src/index.js';
import { resolve as resolveIntent } from '../src/brain/intents.js';

const FEET = { x: 0.5, y: 1, z: 0.5 };

function quarryWorld() {
  const w = new SimpleWorld();
  for (let x = -3; x <= 9; x++) for (let z = -3; z <= 3; z++) w.set(x, 0, z, { name: 'stone', solid: true });
  for (const [x, z] of [[2, 0], [3, 0], [2, 1], [4, 1]]) w.set(x, 1, z, { name: 'cobblestone', solid: true });
  w.set(6, 1, 0, { name: 'iron_ore', solid: true }); // далеко за лимитом
  return w;
}

function stack({ transport, name = 'andy', dir = mkdtempSync(join(tmpdir(), 'faircraft-')), ...rest } = {}) {
  const world = quarryWorld();
  const clock = new FakeClock(0);
  const bot = createFakeBot({ world, feet: FEET, clock, heldItem: 'iron_pickaxe', inventory: [{ name: 'cobblestone', count: 0 }] });
  return createStack({ world, bot, transport, name, dir, clock, brainOptions: { sleep: async () => {}, random: () => 0 }, log: () => {}, ...rest });
}

test('intents: простые команды understandable без LLM (рус и англ)', async () => {
  const a = await resolveIntent('копай 4 желез');
  assert.equal(a.intent, 'mine');
  assert.equal(a.slots.item, 'iron_ore');
  assert.equal(a.slots.count, 4);
  assert.equal((await resolveIntent('иди за мной')).intent, 'follow');
  assert.equal((await resolveIntent('собери 8 дерева')).intent, 'collect');
  assert.equal((await resolveIntent('mine some cobblestone')).intent, 'mine');
  assert.equal((await resolveIntent('стоп')).intent, 'stop');
});

test('мозг лежит (offlinePolicy: fallback): цель всё равно выполняется, в чат — ни одной строки ошибки', async () => {
  const s = stack({ offlinePolicy: 'fallback', transport: async () => { throw new Error('429 rate limit'); } });
  const res = await s.agent.runGoal('добыть 3 cobblestone', { maxIterations: 3 });

  assert.equal(res.outcome, 'auto-complete');
  assert.ok(s.bot.count('cobblestone') >= 3, `собрано ${s.bot.count('cobblestone')}`);
  assert.equal(s.bot.chatLog.filter((l) => /brain|disconnected|429|error/i.test(l)).length, 0, `чат: ${s.bot.chatLog.join(' | ')}`);
  assert.equal(s.report().noise.emitted <= 2, true, `лог ошибок: ${JSON.stringify(s.report())}`);
  assert.equal(s.brain.state, 'degraded');
});

test('модель пытается копнуть за лимитом — отказ с объяснением возвращается в промпт, и она исправляется', async () => {
  const script = [
    '!dig 6,1,0',
    '!dig 2,1,0',
  ];
  const seen = [];
  const s = stack({
    transport: async ({ messages }) => { seen.push(messages); return { text: script.shift() ?? '!status' }; },
  });
  const res = await s.agent.runGoal('разобрать завал', { maxIterations: 2 });

  assert.match(res.history[0].line, /отказ\(out_of_reach\)/, res.history[0].line);
  assert.equal(res.history[1].ok, true);
  assert.match(JSON.stringify(seen[1]), /подойд|ближе/, 'модель должна получить подсказку из отказа');
  assert.equal(s.report().fairness.byCode.out_of_reach, 1);
  assert.equal(s.bot.chatLog.filter((l) => /disconnected/i.test(l)).length, 0);
});

test('три одинаковых отказа = урок в общей базе знаний', async () => {
  const s = stack({
    transport: async () => ({ text: '!dig 6,1,0' }), // заведомо далеко, 4 итерации подряд
  });
  await s.agent.runGoal('копать далёкую руду', { maxIterations: 5 });
  const lessons = s.kb.list('lessons');
  assert.ok(lessons.some((l) => /out_of_reach/.test(l.what)), `уроки: ${JSON.stringify(lessons)}`);
});

test('сессия переживает рестарт: цель и счётчики восстанавливаются', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faircraft-restart-'));
  const world = quarryWorld();
  const clock = new FakeClock(0);
  const first = createStack({
    world, clock, dir,
    bot: createFakeBot({ world, feet: FEET, clock }),
    transport: async () => { throw new Error('offline'); },
    brainOptions: { sleep: async () => {}, random: () => 0 },
    log: () => {},
  });
  await first.agent.runGoal('добыть 2 cobblestone', { maxIterations: 3 });

  const again = new Session({ dir: `${dir}/sessions`, name: 'andy' });
  assert.equal(again.state.goal, 'добыть 2 cobblestone');
  assert.match(again.resumeNote(), /переподключился/);
});

test('KB: навык с координатами не получает статус validated', () => {
  const dir = mkdtempSync(join(tmpdir(), 'faircraft-kb-'));
  const kb = new KnowledgeBase({ dir, name: 'common' });
  kb.saveSkill({ name: 'dig@12', summary: 'копать железо на x=12, y=64, z=-3' });
  assert.equal(kb.promote('dig@12').ok, false, 'привязка к координатам — не обобщаемый навык');
  kb.saveSkill({ name: 'mine-under-slab', summary: 'под верхней плитой копать только с приседом, иначе отказ античита' });
  assert.equal(kb.promote('mine-under-slab').ok, true);
  const found = kb.recall('плита присед копать');
  assert.ok(found.some((f) => f.name === 'mine-under-slab'), JSON.stringify(found));
  assert.match(kb.render(), /\[validated\] mine-under-slab/);
});

test('report() показывает, сколько чит-попыток перехвачено', async () => {
  const s = stack({ transport: async () => ({ text: '!dig 6,1,0\n/tp 1 2 3\n!place 0,1,0 up cobblestone' }) });
  await s.agent.runGoal('проверить границы', { maxIterations: 1 });
  const r = s.report();
  assert.ok(r.fairness.denied >= 2, JSON.stringify(r.fairness));
  assert.ok(r.fairness.byCode.command >= 1, 'slash-команда должна быть отклонена');
});
