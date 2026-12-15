/**
 * Офлайн-поведение: мозг лег → агент НИЧЕГО не делает и молчит, потом сам продолжает.
 * Плюс «запросы уходят норм»: проверяем реальный payload OpenAI-совместимого транспорта.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createStack, createFakeBot, SimpleWorld, FakeClock, Brain, openaiTransport } from '../src/index.js';

const FEET = { x: 0.5, y: 1, z: 0.5 };

function quarryWorld() {
  const w = new SimpleWorld();
  for (let x = -3; x <= 9; x++) for (let z = -3; z <= 3; z++) w.set(x, 0, z, { name: 'stone', solid: true });
  for (const [x, z] of [[2, 0], [3, 0], [2, 1], [4, 1]]) w.set(x, 1, z, { name: 'cobblestone', solid: true });
  return w;
}

/** стек на фейковых часах: sleep двигает время, поэтому «ожидание мозга» детерминированно */
function stack({ transport, brainOptions = {}, ...rest }) {
  const world = quarryWorld();
  const clock = new FakeClock(0);
  const bot = createFakeBot({ world, feet: FEET, clock, heldItem: 'iron_pickaxe' });
  const s = createStack({
    world, bot, transport, clock, dir: mkdtempSync(join(tmpdir(), 'faircraft-offline-')),
    version: '1.21.6', search: false, name: 'idle', log: () => {},
    brainOptions: { sleep: async (ms) => clock.advance(ms), random: () => 0, waitPollMs: 300, breakerCoolMs: 600, maxAttempts: 2, baseMs: 50, ...brainOptions },
    ...rest,
  });
  return { s, clock, bot, world };
}

test('мозг лег + вторичный ИИ выключен: ни действия, ни строки в чат — агент просто стоит', async () => {
  let calls = 0;
  const { s, bot, world } = stack({ offlinePolicy: 'idle',
    transport: async () => { calls++; throw new Error('ECONNREFUSED'); },
  });
  const before = s.gate.summary();
  const r = await s.agent.handle('andy: копай руду');

  assert.equal(r.mode, 'idle');
  assert.equal(bot.actions.length, 0, `тело что-то сделало: ${JSON.stringify(bot.actions)}`);
  assert.equal(bot.chatLog.length, 0, `в чате что-то есть: ${bot.chatLog.join(' | ')}`);
  assert.deepEqual(s.gate.summary().byCode, before.byCode, 'гейт фиксировал попытки действий');
  // retries ограничены: никакой гонки «стучимся каждый тик»
  assert.ok(calls <= 8, `слишком много запросов в мёртвый транспорт: ${calls}`);
  assert.ok(s.brain.probes <= 6, `проб больше бюджета: ${s.brain.probes}`);
});

test('мозг ожил (idle-политика) — агент сам продолжает цель, и только после этого копает', async () => {
  const script = ['!dig 2,1,0', '!dig 3,1,0', '!dig 2,1,1', '!dig 4,1,1'];
  let revived = 0;
  const { s, clock, bot } = stack({
    offlinePolicy: 'idle',
    transport: async () => {
      if (clock.now() < 1500) throw new Error('fetch failed'); // 1.5 «секунды» мозг лежит
      revived++;
      return { text: script.shift() ?? '!status' };
    },
  });

  const res = await s.agent.runGoal('добыть 4 cobblestone', { maxIterations: 6 });

  assert.equal(revived > 0, true, 'после восстановления запросов не было');
  assert.equal(s.brain.state, 'online');
  assert.ok(clock.now() >= 1500, 'агент что-то сделал раньше, чем мозг ожил');
  assert.ok(bot.count('cobblestone') >= 1, `не добыл после оживления: ${bot.count('cobblestone')}`);
  assert.equal(bot.chatLog.filter((l) => /brain|offline|мозг|fetch failed/i.test(l)).length, 0,
    `сбой просочился в чат: ${bot.chatLog.join(' | ')}`);
  assert.ok(s.agent.idle.spans >= 1, 'пауза не записана в статистику');
  assert.equal(s.agent.idle.resumed, 1);
  assert.match(res.outcome, /done|idle|auto-complete|max-iterations/);
});

test('пока мозг лег, автономия тоже стоит: ни копки, ни подхода (offlinePolicy: idle)', async () => {
  const { s, bot, world } = stack({ offlinePolicy: 'idle', transport: async () => { throw new Error('timeout'); } });
  // руда в поле зрения — обычно тело копает сама
  world.set(2, 1, 0, { name: 'diamond_ore', solid: true });
  s.brain.state = 'degraded';
  s.autonomy.setEnabled(false);

  const j = await s.autonomy.step();
  assert.deepEqual(j.skipped, ['brain_offline']);
  assert.equal(j.mined.length, 0);
  assert.equal(bot.count('diamond') + bot.count('diamond_ore'), 0, 'алмазы добыты, когда мозг лег');

  s.brain.state = 'online';
  s.autonomy.setEnabled(true);
  const back = await s.autonomy.step();
  assert.ok(back.mined.length >= 1, `после возвращения не копает: ${JSON.stringify(back)}`);
  assert.ok(bot.count('diamond') + bot.count('diamond_ore') >= 1, `инвентарь: ${JSON.stringify(bot.inventoryList())}`);
});

test('waitOnline не зацикливается на фейковых часах (защита от вечного ожидания)', async () => {
  const brain = new Brain({
    transport: async () => { throw new Error('нет сети'); },
    now: () => 0,
    sleep: async () => {},
    waitMaxLoops: 5,
    breakerCoolMs: 0,
  });
  brain.state = 'degraded';
  const r = await brain.waitOnline({ timeoutMs: 1e9, pollMs: 100 });
  assert.equal(r.online, false);
  assert.equal(r.timedOut, true);
  assert.ok(brain.probes <= 5, `проб больше бюджета: ${brain.probes}`);
});

test('probe() — один крошечный запрос, после него состояние снова online', async () => {
  const seen = [];
  const brain = new Brain({
    transport: async (req) => { seen.push(req); return { text: 'ok' }; },
    now: () => 0, sleep: async () => {},
  });
  brain.state = 'degraded';
  brain.openedAt = 0;
  const r = await brain.probe();
  assert.equal(r.ok, true);
  assert.equal(brain.state, 'online');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].messages.length, 1, 'проба не должна тащить историю');
  assert.equal(seen[0].kind, 'probe');
});

test('запросы уходят корректно: system первым, model/max_tokens/stop/headers, SSE парсится', async () => {
  const reqs = [];
  const sse = [
    'data: {"choices":[{"delta":{"content":"!dig "}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"2,1,0\\n"}}]}\n\n',
    'data: [DONE]\n\n',
  ].join('');
  const body = {
    getReader() {
      const chunks = [new TextEncoder().encode(sse)];
      return { read: async () => (chunks.length ? { done: false, value: chunks.shift() } : { done: true }) };
    },
  };
  const transport = openaiTransport({
    baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:7b', apiKey: 'test-key', maxTokens: 320,
    fetchImpl: async (url, init) => {
      reqs.push({ url, init, body: JSON.parse(init.body) });
      if (init.body.includes('"stream":true')) return { ok: true, body };
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
    },
  });

  const nonStream = await transport({ messages: [{ role: 'user', content: 'копать?' }], system: 'ПРАВИЛА' });
  assert.equal(nonStream.text, 'ok');
  assert.match(reqs[0].url, /127\.0\.0\.1:11434\/v1\/chat\/completions$/);
  assert.equal(reqs[0].init.method, 'POST');
  assert.equal(reqs[0].init.body.includes('"stream"'), false, 'обычный запрос не должен просить стрим');
  assert.equal(reqs[0].body.model, 'qwen2.5-coder:7b');
  assert.equal(reqs[0].body.max_tokens, 320);
  assert.ok(Array.isArray(reqs[0].body.stop));
  assert.equal(reqs[0].body.messages[0].role, 'system');
  assert.equal(reqs[0].body.messages[0].content, 'ПРАВИЛА');
  assert.equal(reqs[0].init.headers.authorization, 'Bearer test-key');
  assert.ok(reqs[0].init.signal, 'таймаут-сигнал должен передаваться');

  let streamed = '';
  for await (const c of transport.stream({ messages: [{ role: 'user', content: 'go' }], system: 'S' })) streamed += c;
  assert.equal(streamed, '!dig 2,1,0\n');
  assert.equal(reqs[1].body.stream, true, 'стрим-запрос обязан просить stream:true');
});

test('429 и 401 различаются в причине, а не превращаются в «brain disconnected»', async () => {
  const reasons = [];
  for (const status of [429, 401, 500]) {
    const transport = openaiTransport({
      apiKey: 'k',
      fetchImpl: async () => ({ ok: false, status, statusText: 'X', text: async () => 'too many requests' }),
    });
    const brain = new Brain({ transport, now: () => 0, sleep: async () => {}, maxAttempts: 1, breakerThreshold: 99 });
    const r = await brain.complete({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.ok, false);
    reasons.push(r.reason);
  }
  assert.match(reasons[0], /429|лимит/i);
  assert.match(reasons[1], /ключ/i);
  assert.match(reasons[2], /500/);
});
