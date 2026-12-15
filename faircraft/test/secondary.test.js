/**
 * Вторичный интеллект: основной мозг лег → включается второй ИИ и ДОДЕЛЫВАЕТ задачу.
 * (offlinePolicy: 'secondary' — по умолчанию; выключается secondary.enabled = false.)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createStack, createFakeBot, SimpleWorld, FakeClock, SecondaryMind, resolveItemName, requiredTool } from '../src/index.js';

const FEET = { x: 0.5, y: 1, z: 0.5 };

function quarryWorld({ far = false } = {}) {
  const w = new SimpleWorld();
  for (let x = -3; x <= 12; x++) for (let z = -3; z <= 3; z++) w.set(x, 0, z, { name: 'stone', solid: true });
  w.set(2, 1, 0, { name: 'cobblestone', solid: true });
  w.set(3, 1, 0, { name: 'cobblestone', solid: true });
  w.set(2, 1, 1, { name: 'coal_ore', solid: true });
  w.set(far ? 10 : 3, 1, 1, { name: 'iron_ore', solid: true });
  return w;
}

function rig({ transport, dead = true, world = quarryWorld(), inventory = [], heldItem = 'stone_pickaxe', ...rest } = {}) {
  const clock = new FakeClock(0);
  const bot = createFakeBot({ world, feet: FEET, clock, heldItem, inventory });
  const s = createStack({
    world, bot, clock, dir: mkdtempSync(join(tmpdir(), 'faircraft-sec-')), version: '1.21.6',
    search: false, name: 'main', log: () => {},
    transport: transport ?? (dead ? async () => { throw new Error('ECONNREFUSED'); } : async () => ({ text: '!status' })),
    brainOptions: { sleep: async (ms) => clock.advance(ms), random: () => 0, maxAttempts: 2, breakerCoolMs: 500, waitPollMs: 200 },
    ...rest,
  });
  return { s, bot, world, clock };
}

test('основной мозг лёг — вторичный ИИ сам доделывает цель (и это не чат-заглушка)', async () => {
  const { s, bot } = rig({});
  assert.equal(s.secondary instanceof SecondaryMind, true, 'вторичный интеллект не создан');

  const r = await s.agent.runGoal('добыть 2 cobblestone', { maxIterations: 4 });

  assert.match(r.outcome, /secondary-done|done/, `итог: ${r.outcome} / ${JSON.stringify(s.secondary.report())}`);
  assert.ok(bot.count('cobblestone') >= 1, `вторичный ничего не добыл: ${JSON.stringify(bot.inventoryList())}`);
  assert.ok(s.secondary.stats.steps >= 1);
  assert.equal(bot.chatLog.filter((l) => /brain|offline|мозг|ECONN/i.test(l)).length, 0, `в чате мусор: ${bot.chatLog.join(' | ')}`);
});

test('настройка выключает второй ИИ: тогда агент просто стоит (прежнее поведение)', async () => {
  const { s, bot } = rig({ secondary: { enabled: false } });
  const r = await s.agent.runGoal('добыть 2 cobblestone', { maxIterations: 3 });

  assert.equal(s.secondary, null, 'вторичный интеллект не должен создаваться');
  assert.equal(r.outcome, 'idle');
  assert.equal(bot.actions.length, 0, `тело что-то делало без мозга: ${JSON.stringify(bot.actions)}`);
  assert.equal(bot.chatLog.length, 0);
});

test('вторичный ИИ думает деревом крафта: печь → топливо → слиток, а не угадывает', () => {
  const { s, bot } = rig({});
  const tasks = s.secondary.plan('сделай железную кирку', null);
  const items = tasks.map((t) => t.item);
  assert.ok(items.includes('iron_pickaxe'), `нет цели iron_pickaxe: ${items.join(', ')}`);
  assert.ok(items.includes('iron_ingot') || items.includes('iron_ore'), `нет цепочки железа: ${items.join(', ')}`);
  assert.ok(items.includes('furnace') || items.includes('coal') || items.includes('charcoal'),
    `нет печи/топлива: ${items.join(', ')}`);
  // порядок важен: ингредиент идёт раньше того, что из него делается
  assert.ok(items.indexOf('cobblestone') < items.indexOf('furnace') || !items.includes('furnace'),
    `furnace раньше своих ингредиентов: ${items.join(' → ')}`);
  void bot;
});

test('он знает, каким инструментом что добывается (алмаз железной киркой, обсидиан — алмазной)', () => {
  assert.equal(requiredTool('diamond_ore')?.tier, 'iron');
  assert.equal(requiredTool('obsidian')?.tier, 'diamond');
  assert.equal(requiredTool('cobblestone')?.tier, 'wooden');
  assert.equal(requiredTool('dirt'), null, 'земля не требует инструмента');

  const { s, bot, world } = rig({ inventory: [{ name: 'oak_log', count: 4 }], heldItem: 'wooden_pickaxe' });
  world.set(2, 1, 2, { name: 'diamond_ore', solid: true });
  const pre = s.secondary.toolPrerequisite('diamond_ore');
  assert.equal(pre.item, 'iron_pickaxe', `нужен другой инструмент: ${JSON.stringify(pre)}`);
  assert.equal(resolveItemName('сделай железную кирку', s.knowledge.recipes), 'iron_pickaxe');
  assert.equal(resolveItemName('деревянный меч', s.knowledge.recipes), 'wooden_sword');
  void bot;
});

test('возврат управления: основной мозг ожил → вторичный отдаёт ход и записывает, что уже сделано', async () => {
  let modelCalls = 0;
  const { s, bot } = rig({
    transport: async () => {
      modelCalls++;
      if (modelCalls === 1) throw new Error('ETIMEDOUT'); // первый ход — мозг лег
      return { text: '!dig 3,1,1' };                       // дальше он ожил
    },
  });
  s.brain.state = 'degraded';
  s.brain.openedAt = 0;

  const secondary = s.secondary;
  const orig = secondary.agent.execute.bind(secondary.agent);
  let executed = 0;
  secondary.agent.execute = async (...a) => {
    executed++;
    const r = await orig(...a);
    if (executed >= 2) { s.brain.state = 'online'; s.brain.openedAt = null; } // мозг «очнулся» на середине
    return r;
  };

  const r = await secondary.finishGoal({ goal: 'добыть 2 cobblestone', observation: null });
  assert.equal(r.outcome, 'yield', `управление не вернулось: ${JSON.stringify(r)}`);
  assert.match(r.reason, /вернулся/);

  const note = (s.session.turns ?? []).filter((m) => /вторичный интеллект/.test(m.content ?? ''));
  assert.ok(note.length >= 1, 'основной мозг не узнал, что сделал вторичный');
  void bot;
});

test('вторичный ИИ не читерит: его действия идут через тот же гейт честности', async () => {
  const world = quarryWorld({ far: true });   // iron_ore в 10 блоках — недостижимо
  const { s, bot } = rig({ world, inventory: [] });
  const before = s.gate.summary();

  const r = await s.secondary.finishGoal({ goal: 'добыть iron_ore', observation: await s.agent.observe() });

  // либо легальный подход к видимому, либо отказ гейта — но нелегального действия нет
  const illegal = s.gate.summary().byCode;
  for (const code of ['flight', 'teleport', 'command', 'noclip', 'instabreak']) {
    assert.ok(!illegal[code], `вторичный протолкнул чит: ${code}`);
  }
  assert.ok(r.tasks.length >= 1);
  assert.equal(bot.chatLog.filter((l) => /мозг|offline/i.test(l)).length, 0);
  void before;
});

test('свой второй мозг (ollama-подобный транспорт) подключается и сам даёт команды', async () => {
  const asked = [];
  const secondTransport = async ({ messages, system, kind }) => {
    asked.push({ messages, system, kind });
    return { text: '!craft cobblestone 1\n!dig 2,1,0\n' };
  };
  const { s, bot } = rig({
    secondary: { transport: secondTransport, maxSteps: 3 },
    inventory: [{ name: 'cobblestone', count: 32 }],
  });
  assert.equal(s.secondary.brain ? 'второй мозг' : 'нет', 'второй мозг');

  const r = await s.secondary.finishGoal({ goal: 'добыть 2 cobblestone', observation: await s.agent.observe() });
  assert.equal(asked.length >= 1, true, 'второй мозг не был спрошен');
  assert.equal(asked[0].kind, 'secondary');
  assert.match(asked[0].system, /вторичный интеллект/);
  assert.ok(s.secondary.stats.llmTurns >= 1, `планировщик подменил мозг: ${JSON.stringify(s.secondary.report())}`);
  assert.ok(r.did.length >= 1);
  void bot;
});
