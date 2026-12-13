import test from 'node:test';
import assert from 'node:assert/strict';

import { Brain, BRAIN_STATE } from '../src/brain/client.js';
import { LogGate, guardChatClient } from '../src/brain/guard.js';

const fail = (msg = '429 limit') => { const e = new Error(msg); throw e; };

function harness({ transport, now = () => 0, sleep = async () => {} } = {}) {
  const lines = [];
  const chat = [];
  const guard = new LogGate({ now, write: (l) => lines.push(l), sink: (l) => lines.push('E ' + l) });
  guard.attachChat((t) => chat.push(t));
  const brain = new Brain({
    transport, guard, now, sleep,
    baseMs: 500, capMs: 8000, jitter: 0,
    breakerThreshold: 3, breakerCoolMs: 30000,
    random: () => 0,
  });
  return { brain, guard, lines, chat };
}

test('60 падений API подряд = одна строка в логе, ноль строк в чат', async () => {
  const { brain, guard, lines, chat } = harness({ transport: async () => fail('rate limit exceeded') });

  let ok = 0;
  for (let i = 0; i < 60; i++) {
    const r = await brain.complete({ messages: [{ role: 'user', content: 'копай' }] });
    if (r.ok) ok++;
  }

  assert.equal(ok, 0);
  assert.equal(brain.state, BRAIN_STATE.DEGRADED);
  assert.equal(lines.filter((l) => /brain|LLM/i.test(l)).length, 1, `сообщений об ошибке должно быть одно, вот логи:\n${lines.join('\n')}`);
  assert.equal(chat.length, 0, 'в чат не должно улететь ни одной ошибки');
  assert.equal(guard.counts().suppressed > 50, true, 'повторы должны считаться подавленными');
});

test('никогда не возвращает в качестве ответа «My brain disconnected»', async () => {
  const { brain } = harness({ transport: async () => fail('ETIMEDOUT') });
  for (let i = 0; i < 10; i++) {
    const r = await brain.complete({ messages: [{ role: 'user', content: 'привет' }] });
    assert.equal(r.ok, false);
    assert.ok(!/brain disconnected/i.test(JSON.stringify(r)));
    assert.ok(['breaker_open', 'offline'].includes(r.code));
  }
});

test('экспоненциальный backoff перед тем, как рубильник откроется', async () => {
  const waits = [];
  const { brain } = harness({
    transport: async () => fail('500 internal'),
    sleep: async (ms) => { waits.push(ms); },
  });
  await brain.complete({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(waits.length, 2, `две паузы между тремя попытками, есть ${waits.length}`);
  assert.ok(waits[1] > waits[0], `backoff должен расти: ${waits.join(' → ')}`);
  assert.equal(waits[0], 500);
  assert.equal(waits[1], 1000);
});

test('после cooldown-таймера мозг возвращается и это одна строка «восстановлен»', async () => {
  let t = 0;
  let broken = true;
  const { brain, lines } = harness({
    now: () => t,
    sleep: async (ms) => { t += ms; },
    transport: async () => { if (broken) fail('connection reset'); return { text: 'готово' }; },
  });

  const a = await brain.complete({ messages: [] });
  assert.equal(a.ok, false);
  const b = await brain.complete({ messages: [] });
  assert.equal(b.code, 'breaker_open');

  broken = false;
  t += 31000; // cooldown рубильника прошёл
  const c = await brain.complete({ messages: [] });
  assert.equal(c.ok, true, c.reason);
  assert.equal(c.text, 'готово');
  assert.equal(brain.state, BRAIN_STATE.ONLINE);
  assert.equal(lines.filter((l) => /снова доступен/i.test(l)).length, 1);
  assert.equal(brain.outages.length, 1);
});

test('длинный контекст: история укорачивается, а не падает ошибкой', async () => {
  const seen = [];
  const { brain } = harness({
    transport: async ({ messages }) => {
      seen.push(messages.length);
      if (messages.length > 2) fail('This model\'s maximum context length is 8192 tokens');
      return { text: 'ok' };
    },
    sleep: async () => {},
  });
  const msgs = Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `ход ${i}` }));
  const r = await brain.complete({ messages: msgs });
  assert.equal(r.ok, true, r.reason);
  assert.ok(seen.some((n) => n < msgs.length), 'история должна была укоротиться');
});

test('LogGate: чат не чаще одной такой же строки в окно, остаток — счётчиком', () => {
  let t = 0;
  const out = [];
  const gate = new LogGate({ now: () => t, minIntervalMs: 2000, windowMs: 5000, write: (l) => out.push(l) });
  gate.attachChat((l) => out.push('CHAT: ' + l));
  for (let i = 0; i < 500; i++) { t += 1; gate.say('иду копать'); }
  assert.equal(out.length, 1, `500 одинаковых реплик → одна, а не ${out.length}`);
  t += 6000;
  gate.say('иду копать');
  assert.equal(out.length, 3, 'после закрытия окна — сводка о подавленных + новая строка');
  assert.match(out.join('\n'), /повторов подавлено/);
});

test('guardChatClient перехватывает старые строки-заглушки у непереписанного кода', () => {
  let t = 0;
  const sent = [];
  const client = { chat: (x) => sent.push(x) };
  const out = [];
  const gate = new LogGate({ now: () => t, write: (l) => out.push(l), minIntervalMs: 1000 });
  guardChatClient(client, gate);
  for (let i = 0; i < 40; i++) { t += 1; client.chat('My brain disconnected, try again.'); }
  assert.equal(sent.filter((x) => /brain disconnected/i.test(x)).length, 0, 'заглушка не должна уходить игрокам');
  assert.equal(sent.length, 0, 'в чат — ни одной строки, только лог');
  assert.equal(out.length, 1, `в логе ровно одна строка про сбой, а не ${out.length}`);
});
