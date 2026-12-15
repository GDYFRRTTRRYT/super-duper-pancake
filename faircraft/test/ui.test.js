import test from 'node:test';
import assert from 'node:assert/strict';

import { createStack } from '../src/index.js';
import { createFakeBot, FakeClock } from '../src/body/fake.js';
import { SimpleWorld } from '../src/fairness/world.js';
import { createApi } from '../src/ui/api.js';
import { createUiServer } from '../src/ui/server.js';
import { demoWorld } from '../src/ui/run.js';

/** офлайн-стек: мозг всегда падает → работает второй ИИ, интерфейс обязан это показывать */
function rig() {
  const world = demoWorld({});
  const bot = createFakeBot({
    world, feet: { x: 1.5, y: 64, z: 0.5 }, heldItem: 'iron_pickaxe',
    inventory: [{ name: 'dirt', count: 64 }, { name: 'cobblestone', count: 40 }, { name: 'oak_log', count: 8 }, { name: 'torch', count: 6 }, { name: 'bread', count: 3 }],
    clock: new FakeClock(0),
  });
  bot.entities = [{ name: 'creeper', x: 3, y: 64, z: 2, health: 20 }];
  bot.time = () => 13800;
  const stack = createStack({
    world, bot, version: '1.21.6', language: 'ru', search: false, log: () => {},
    transport: async () => { throw new Error('brain is down'); },
    secondary: { maxSteps: 50 },
  });
  return { stack, api: createApi({ stack, log: () => {} }), bot, world };
}

test('GET /state: всё, что нужно окну, за один запрос', async () => {
  const { api } = rig();
  const r = await api.call('GET', '/state');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.language, 'ru');
  assert.deepEqual(r.languages, ['ru', 'en', 'de', 'uk', 'tr']);
  assert.ok(r.version.resolved.length >= 3);
  assert.equal(r.brain.online, true, 'мозг «онлайн», пока сессия жива: обрыв показан в offline');
  assert.ok(Array.isArray(r.inventory) && r.inventory.some((i) => i.name === 'dirt'));
  assert.ok(r.hazards.score > 0, `крипер рядом — риск обязан быть: ${JSON.stringify(r.hazards)}`);
  assert.ok(r.hazards.list.length >= 1);
  assert.ok(r.blueprints.length >= 8);
  assert.ok(r.voice.corpus >= 8000, `корпус реплик на языке: ${r.voice.corpus}`);
  assert.ok(Object.values(r.voice.corpusTotal).reduce((a, b) => a + b, 0) >= 20000, 'всего реплик по всем языкам');
  assert.ok(r.ui && r.ui.holo, 'подписи интерфейса переведены');
  assert.ok(r.holo.cells >= 0);
  assert.ok(!/brain disconnected/i.test(JSON.stringify(r)), 'никакого шума про обрыв в данных для чата');
});

test('POST /chat: команда игрока проходит через гейт и не льёт мусор в чат', async () => {
  const { api, bot, stack } = rig();
  const ok = await api.call('POST', '/chat', { text: '!status' });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const cheat = await api.call('POST', '/chat', { text: '/give @s diamond' });
  assert.equal(cheat.ok, false, 'команда оператора запрещена');
  assert.ok(cheat.results.some((x) => x.ok === false), 'в ответе есть отказ с кодом');
  assert.equal(bot.chatLog.length, 0, 'отказ идёт в логи, а не в чат');
  assert.ok(stack.gate.summary().denied >= 1, JSON.stringify(stack.gate.summary()));
  assert.ok(stack.gate.denials.some((d) => d.code === 'command' && /give/i.test(String(d.reason))), JSON.stringify(stack.gate.denials.slice(-2)));
  assert.equal(stack.gate.denials.at(-1).cheat, 'console', 'читерский класс отказа подписан');
});

test('POST /goal: офлайн-цель доводится до результата (стройка + добыча)', async () => {
  const { api, stack, bot } = rig();
  const r = await api.call('POST', '/goal', { text: 'построй нору', body: {} });
  assert.equal(r.ok, true, r.error);
  assert.match(String(r.outcome), /secondary-done|done/, JSON.stringify(r).slice(0, 300));
  assert.ok(stack.secondary.stats.built >= 4, `поставлено блоков: ${stack.secondary.stats.built}`);
  assert.equal(bot.chatLog.length, 0);
  const illegal = (stack.gate.denials ?? []).filter((x) => /teleport|instant|noclip|x_ray/.test(String(x.cheat ?? '')));
  assert.equal(illegal.length, 0, 'рефлекс не имеет права на чит: ' + JSON.stringify(illegal));
});

test('GET /holo и POST /holo/blueprint: голограмма + мысленная постройка', async () => {
  const { api } = rig();
  await api.call('POST', '/chat', { text: '!status' });
  const h = await api.call('GET', '/holo?levels=2&span=5&turns=4');
  assert.equal(h.ok, true, h.error);
  assert.ok(h.cells.length > 20, `клеток: ${h.cells.length}`);
  assert.equal(h.frames.length, 4, 'кадры для вращения');
  for (const c of h.cells) {
    assert.ok(Number.isInteger(c.x) && Number.isInteger(c.y) && Number.isInteger(c.z), JSON.stringify(c));
    assert.ok(typeof c.name === 'string' && c.name.length > 1);
  }
  assert.match(h.prompt, /голограмма/);

  const bp = await api.call('POST', '/holo/blueprint', { name: 'shelter', size: 3 });
  assert.equal(bp.ok, true, bp.error);
  assert.ok(bp.cells.length >= 4);
  assert.ok(bp.queue.total >= 1);
  assert.match(bp.hologram, /y=/);
  assert.equal(bp.diff.placed, 0, 'в свежем мире чертежа ещё нет');

  const build = await api.call('POST', '/holo/blueprint', { name: 'shelter', size: 3, build: true });
  assert.equal(build.ok, true);
  assert.ok(build.executed.length >= 1);
  assert.ok(build.diff.placed >= build.executed.filter((e) => e.ok).length - 1, `дифф: ${JSON.stringify(build.diff)}`);

  const bad = await api.call('POST', '/holo/blueprint', { name: 'несуществующий' });
  assert.equal(bad.ok, false);
  assert.ok(Array.isArray(bad.blueprints) && bad.blueprints.length >= 8);
});

test('POST /settings: язык, политика офлайна и второй ИИ переключаются на лету', async () => {
  const { api, stack } = rig();
  const en = await api.call('POST', '/settings', { language: 'en' });
  assert.equal(en.ok, true, en.error);
  assert.equal(en.state.language, 'en');
  assert.equal(stack.agent.i18n.lang, 'en');
  assert.match(en.state.ui.holo, /Hologram/);

  const idle = await api.call('POST', '/settings', { offlinePolicy: 'idle', secondaryEnabled: false, thinkAloud: false, hazardsEnabled: false });
  assert.equal(idle.applied.offlinePolicy, 'idle');
  assert.equal(idle.state.secondary.enabled, false);
  assert.equal(stack.secondary.enabled, false);

  const back = await api.call('POST', '/settings', { secondaryEnabled: true, offlinePolicy: 'secondary' });
  assert.equal(back.state.secondary.enabled, true);

  const tts = await api.call('POST', '/settings', { ttsEngine: 'none' });
  assert.equal(tts.applied.ttsEngine, 'none');
});

test('помощь в интерфейсе: провайдеры, где ключ, конфиг, врач, разбор ошибки', async () => {
  const { api } = rig();
  const help = await api.call('GET', '/help');
  assert.equal(help.ok, true);
  assert.ok(help.providers.length >= 20);
  assert.ok(help.guide.length > 5000);
  assert.ok(help.triageIds.length >= 15);

  const where = await api.call('GET', '/help/where?q=ollama');
  assert.equal(where.card.ok, true);
  assert.match(where.card.baseUrl, /11434/);
  assert.equal(where.card.needsKey, false);

  const cfg = await api.call('POST', '/help/config', { provider: 'groq' });
  assert.match(cfg.config.baseUrl, /api\.groq\.com/);

  const tri = await api.call('POST', '/help/triage', { text: '401 invalid api key' });
  assert.ok(tri.matches.some((m) => m.id === 'auth_401'), JSON.stringify(tri));
  assert.ok(tri.matches[0].do.length >= 1);

  const doc = await api.call('POST', '/help/doctor', { baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-test-123456' });
  assert.equal(doc.ok, true, 'врач обязан отработать даже на мёртвом порту');
  assert.equal(doc.passed, false, 'но вывод — соединение не поднято');
  assert.ok(doc.report.steps.some((x) => !x.ok && (x.hint ?? '').length > 4), JSON.stringify(doc.report.steps));
  assert.match(doc.text, /tcp|ECONNREFUSED|отказ|refus/i);

  // недоступный/кривой сайт не должен давать пустой экран: либо текст страницы, либо встроенная справка
  const site = await api.call('POST', '/help/site', { url: 'https://console.groq.com/keys' });
  assert.equal(site.ok, true, JSON.stringify(site).slice(0, 200));
  assert.ok(['live', 'cache', 'bundle', 'offline'].includes(site.via), site.via);
  assert.ok((site.text ?? '').length > 20 || (site.passages ?? []).length > 0, 'хоть что-то читателю нужно отдать');
});

test('GET /thoughts и /voices: вторичный интеллект думает вслух, реплик много', async () => {
  const { api, stack } = rig();
  await api.call('POST', '/goal', { text: 'построй нору' });
  const th = await api.call('GET', '/thoughts');
  assert.equal(th.ok, true);
  assert.ok(th.thoughts.length >= 3, `мыслей: ${th.thoughts.length}`);
  for (const t of th.thoughts) {
    assert.ok(typeof t.text === 'string' && t.text.length > 3);
    assert.equal(/[{}]/.test(t.text), false, `неподставленный слот: ${t.text}`);
  }
  const v = await api.call('GET', '/voices');
  assert.equal(v.ok, true);
  assert.ok(v.corpus >= 8000, `корпус: ${v.corpus}`);
  assert.ok(v.sample.length >= 5);
  assert.ok(v.engine);

  const sp = await api.call('POST', '/speak', { text: 'готово', intent: 'done' });
  assert.equal(sp.ok, true, sp.error);
  assert.ok(['library', 'synth', 'silent', 'subtitle'].includes(sp.via ?? (sp.played ? 'library' : 'silent')), JSON.stringify(sp));
});

test('несуществующий маршрут и битое тело не роняют API', async () => {
  const { api } = rig();
  const miss = await api.call('GET', '/nope');
  assert.equal(miss.ok, false);
  assert.match(miss.error, /нет такого маршрута/);
  const bad = await api.call('POST', '/chat', {});
  assert.equal(bad.ok, false);
  assert.match(bad.error, /нужен текст/);
});

test('HTTP-мост: те же маршруты через fetch + SSE-лента', async () => {
  const { stack } = rig();
  const ui = await createUiServer({ stack, port: 0, host: '127.0.0.1', log: () => {} });
  try {
    const st = await (await fetch(`${ui.url}/api/state`)).json();
    assert.equal(st.ok, true);
    assert.equal(st.language, 'ru');
    const chat = await (await fetch(`${ui.url}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '!status' }) })).json();
    assert.equal(chat.ok, true);
    const route = await (await fetch(`${ui.url}/api/__missing`)).json();
    assert.equal(route.ok, false);

    const page = await (await fetch(`${ui.url}/`)).text();
    assert.match(page, /faircraft/);
    assert.match(page, /holo-canvas/, 'на странице есть 3D-полотно голограммы');
    const css = await (await fetch(`${ui.url}/styles.css`)).text();
    assert.match(css, /\.panel/);
    const js = await (await fetch(`${ui.url}/app.js`)).text();
    assert.match(js, /drawVoxel/);

    const ctl = new AbortController();
    const ev = await fetch(`${ui.url}/api/events`, { signal: ctl.signal });
    assert.match(ev.headers.get('content-type') ?? '', /text\/event-stream/);
    ui.bus.emit('chat', { me: 'привет' });
    ctl.abort();
  } finally {
    await ui.stop();
  }
});
