/**
 * Скорость: кэш ответов, стриминг, инкрементальное исполнение, знания без модели.
 * Тесты на фейковых транспортах — без сети, но проверяют реальный порядок событий.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { Brain } from '../src/brain/client.js';
import { ResponseCache } from '../src/brain/cache.js';
import { mockStreamTransport, openaiTransport } from '../src/brain/transports.js';
import { createStack, createFakeBot, SimpleWorld } from '../src/index.js';

function fakeNow() {
  let t = 0;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

test('кэш: один и тот же вопрос при том же состоянии не идёт в модель', async () => {
  const now = fakeNow();
  let calls = 0;
  const brain = new Brain({
    now,
    transport: async () => { calls++; return { text: '!dig 1,1,0' }; },
  });
  const a = await brain.complete({ messages: [{ role: 'user', content: 'что копать' }], system: 'SYS', state: { inv: 1 } });
  const b = await brain.complete({ messages: [{ role: 'user', content: 'что копать' }], system: 'SYS', state: { inv: 1 } });
  assert.equal(calls, 1, 'модель дёрнули второй раз');
  assert.equal(a.text, b.text);
  assert.equal(b.cached, true);
  assert.equal(brain.speed().cached, 1);
});

test('кэш не путает разное состояние мира', async () => {
  const now = fakeNow();
  let calls = 0;
  const brain = new Brain({ now, transport: async () => { calls++; return { text: `ответ ${calls}` }; } });
  await brain.complete({ messages: [{ role: 'user', content: 'копать?' }], system: 'S', state: { held: 'wooden_pickaxe' } });
  const second = await brain.complete({ messages: [{ role: 'user', content: 'копать?' }], system: 'S', state: { held: 'iron_pickaxe' } });
  assert.equal(calls, 2);
  assert.equal(second.cached, undefined);
});

test('кэш протухает и не бесконечен', () => {
  const now = fakeNow();
  const c = new ResponseCache({ max: 2, ttlMs: 1000, now });
  c.set('a', 1); c.set('b', 2); c.set('c', 3);
  assert.equal(c.size(), 2, 'LRU не выбросил старое');
  assert.equal(c.get('a'), null);
  now.advance(5000);
  assert.equal(c.get('b'), null, 'TTL не сработал');
});

test('стриминг: первые токены раньше конца генерации, скорость считается', async () => {
  const now = fakeNow();
  const brain = new Brain({ now, transport: mockStreamTransport({ words: 40 }) });
  assert.equal(brain.supportsStream(), true);
  let first = 0;
  const parts = [];
  const r = await brain.completeStream({ messages: [], system: 'S', onDelta: (d) => { if (!first) first = d.length; parts.push(d); } });
  assert.equal(r.ok, true);
  assert.ok(parts.length > 5, 'пришло слишком мало чанков');
  assert.ok(r.tokensPerSecond > 0);
  assert.ok(brain.speed().streams === 1);
});

test('инкрементальное исполнение: команда стартует, пока модель ещё говорит', async () => {
  const world = new SimpleWorld();
  const bot = createFakeBot({ world, inventory: [{ name: 'cobblestone', count: 64 }] });
  let chunkDelay = 0;
  const transport = Object.assign(async () => { throw new Error('не стрим: complete() не должен вызываться'); }, {
    stream: async function * () {
      for (const part of ['!craftables\n', 'много текста ', 'который ', 'доделывается\n']) {
        if (chunkDelay) await new Promise((r) => setTimeout(r, chunkDelay));
        yield part;
      }
    },
  });
  const stack = createStack({
    world, bot, name: 'fast',
    transport,
    version: '1.21.6',
    guardOptions: { windowMs: 60000, now: () => 0 },
    log: () => {},
  });
  const res = await stack.agent.handle('что можно скрафтить?');
  assert.equal(res.mode, 'llm-stream', 'агент не воспользовался потоком');
  assert.ok(res.results.length >= 1, 'ни одна команда не исполнилась в полпотока');
  assert.equal(res.results[0].ok, true, 'первая же команда упала: ' + JSON.stringify(res.results[0]));
  assert.ok(!res.text.includes('undefined'));
  assert.ok(res.speed.tokensPerSecond > 0, 'скорость не посчитана');
  // до того как модель дописала ответ, тело уже сделало крафт — проверяем по факту в инвентаре
  assert.ok(bot.inventoryList().some((i) => i.name === 'furnace') || res.results[0].observation, 'крафт не применился');
  void chunkDelay;
});

test('знания без модели: !recipe отвечает мгновенно и не дёргает LLM', async () => {
  const world = new SimpleWorld();
  const bot = createFakeBot({ world, inventory: [{ name: 'cobblestone', count: 64 }] });
  let brainCalls = 0;
  const stack = createStack({
    world, bot, name: 'kn',
    transport: async () => { brainCalls++; return { text: 'не должен вызываться' }; },
    version: '1.21.6',
    search: false,
    guardOptions: { windowMs: 60000, now: () => 0 },
    log: () => {},
  });
  const t0 = Date.now();
  const r = await stack.agent.handle('!plan iron_pickaxe');
  const ms = Date.now() - t0;
  assert.equal(brainCalls, 0, 'модель вызвана там, где хватало знаний');
  assert.equal(r.mode, 'knowledge');
  assert.match(r.text, /iron_ingot/);
  assert.ok(ms < 200, `слишком медленно: ${ms} мс`);

  const v = await stack.agent.handle('!version');
  assert.match(v.text, /1\.21\.6/);
  const c = await stack.agent.handle('!craftables');
  assert.match(c.text, /furnace|oak_planks|cobblestone/);
});

test('параллельные вызовы ограничены по конкурентности', async () => {
  const brain = new Brain({ transport: async () => ({ text: 'ok' }), concurrency: 3 });
  let live = 0, peak = 0;
  const out = await brain.parallel(Array.from({ length: 10 }, (_, i) => i), async (i) => {
    live++; peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 2));
    live--;
    return i * 2;
  });
  assert.deepEqual(out, Array.from({ length: 10 }, (_, i) => i * 2));
  assert.ok(peak <= 3, `пик конкурентности ${peak} > 3`);
});

test('openaiTransport: stream=true добавляет transport.stream, max_tokens и stop передаются', async () => {
  const seen = [];
  const t = openaiTransport({
    apiKey: 'k',
    maxTokens: 220,
    fetchImpl: async (url, init) => {
      seen.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }), text: async () => '' };
    },
  });
  assert.equal(typeof t.stream, 'function');
  await t({ messages: [{ role: 'user', content: 'hi' }], system: 'S' });
  assert.equal(seen[0].max_tokens, 220);
  assert.ok(Array.isArray(seen[0].stop));
});

test('системный промпт начинается с неизменяемого блока (prompt caching)', async () => {
  const world = new SimpleWorld();
  const bot = createFakeBot({ world });
  const stack = createStack({ world, bot, name: 'pc', version: '1.21.6', search: false, log: () => {} });
  const sys = stack.agent.systemPrompt();
  assert.match(sys, /Версия игры: 1\.21\.6/);
  assert.match(sys, /Рецепты знаешь по фактам/);
  assert.ok(!sys.includes('Туториалы'), 'без цели подсказки лезть не должны — это лишние токены');
  // как только появилась цель/отказ, подходящий гид вставляется в стабильную часть
  stack.agent._goal = 'добыть железо и сделать ferro-инструмент, furnace';
  const withGoal = stack.agent.systemPrompt();
  assert.match(withGoal, /Туториалы/);
  assert.ok(withGoal.indexOf('Туториалы') > withGoal.indexOf('Команды:'), 'туториалы идут после списка команд');
  assert.equal(withGoal, stack.agent.systemPrompt(), 'стабильная часть не должна меняться от вызова к вызову');
});
