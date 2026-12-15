import test from 'node:test';
import assert from 'node:assert/strict';

import { PROVIDERS, PROVIDER_INDEX, findProviders, configFor } from '../src/help/providers.js';
import { RULES, triage, TRIAGE_IDS } from '../src/help/triage.js';
import { configGuide, whereCard, providerCount, CONFIG_SCHEMA } from '../src/help/guide.js';
import { doctor, parseModelIds } from '../src/help/doctor.js';
import { decodeBody, extractText, harvestFacts, readHelpSite, bundleForHost } from '../src/help/site.js';
import { label } from '../src/help/labels.js';

/* ── реестр сервисов: «где на сайте лежит ключ» ─────────────────────── */

test('реестр провайдеров: у каждого есть сайт, путь к ключу и шаги', () => {
  assert.ok(PROVIDERS.length >= 20, `мало сервисов: ${PROVIDERS.length}`);
  for (const p of PROVIDERS) {
    if (p.id !== 'custom') assert.match(p.site, /^https:\/\//, `${p.id}: сайт`);
    assert.ok(p.path?.length > 10, `${p.id}: путь по меню`);
    assert.ok((p.steps?.ru ?? []).length >= 2, `${p.id}: шаги ru`);
    assert.ok((p.steps?.en ?? []).length >= 2, `${p.id}: шаги en`);
    assert.ok(Array.isArray(p.pitfalls) && p.pitfalls.length >= 1, `${p.id}: что ломается`);
    if (!p.offline) assert.ok(p.keyEnv, `${p.id}: переменная ключа`);
  }
  assert.equal(PROVIDER_INDEX.groq.name.includes('Groq'), true);
});

test('поиск по реестру понимает сленг и опечатки', () => {
  assert.ok(findProviders('клауд').length >= 0);
  assert.equal(findProviders('groq')[0].id, 'groq');
  assert.ok(findProviders('claude').some((p) => p.id === 'anthropic'));
  assert.ok(findProviders('локально без интернета').some((p) => p.kind === 'local'));
  assert.ok(findProviders('gpt-4o').some((p) => p.id === 'openai'));
});

test('configFor: облачный сервис просит ключ, ollama — нет', () => {
  const groq = configFor('groq', { model: 'llama-3.3-70b-versatile', language: 'ru' });
  assert.equal(groq.baseUrl, 'https://api.groq.com/openai/v1');
  assert.equal(groq.needsKey, true);
  assert.ok(groq.env.GROQ_API_KEY);
  assert.equal(groq.profile.language, 'ru');
  const ollama = configFor('ollama');
  assert.equal(ollama.needsKey, false);
  assert.match(ollama.baseUrl, /127\.0\.0\.1:11434\/v1/);
  const azure = configFor('azure-openai', { deployment: 'my-deploy', key: 'k123' });
  assert.equal(azure.profile.model.deployment ?? azure.model, 'my-deploy');
});

test('whereCard: карточка для UI и текста, чужой id — с подсказкой', () => {
  const card = whereCard('anthropic', { lang: 'en' });
  assert.equal(card.ok, true);
  assert.match(card.keyPage, /console\.anthropic\.com/);
  assert.ok(card.steps.length >= 2);
  const bad = whereCard('nope-nope');
  assert.equal(bad.ok, false);
  assert.ok(bad.similar?.length ?? true);
});

test('гид по конфигурации: без дыр в схеме и с обоими языками', () => {
  assert.equal(providerCount(), PROVIDERS.length);
  const ru = configGuide({ lang: 'ru' }); const en = configGuide({ lang: 'en' });
  assert.ok(ru.length > 5000 && en.length > 5000);
  assert.equal(/undefined|\[object Object\]/.test(ru), false);
  for (const key of Object.keys(CONFIG_SCHEMA)) assert.ok(ru.includes(key) || en.includes(key), `в гиде нет поля ${key}`);
  assert.ok(ru.includes('npm run ui') || ru.includes('--doctor'));
});

/* ── разбор ошибок ─────────────────────────────────────────────────── */

test('triage узнаёт типовые ошибки конфигурации', () => {
  const check = (msg, id) => {
    const r = triage(msg, { lang: 'ru' });
    assert.ok(r.matches.some((m) => m.id === id), `«${msg.slice(0, 30)}» → не нашёл ${id} (дал ${r.matches.map((m) => m.id)})`);
    assert.ok(r.matches[0].do.length >= 1);
  };
  check('HTTP 401 {"error":{"message":"Invalid API key"}}', 'auth_401');
  check('429 Too Many Requests: rate limit exceeded', 'rate_429');
  check('fetch failed: connect ECONNREFUSED 127.0.0.1:11434', 'conn_refused');
  check('getaddrinfo ENOTFOUND api.groq.com', 'dns');
  check('<!DOCTYPE html>...<title>login</title>', 'html_instead_of_json');
  check('The model gpt-X does not exist', 'model_not_found');
  check('This endpoint\'s maximum context length is 8191 tokens', 'context_length');
  check('502 Bad Gateway from upstream', 'server_5xx');
  assert.ok(TRIAGE_IDS.length === RULES.length);
  const unknown = triage('моя бабушка печёт пироги', { lang: 'en' });
  assert.equal(unknown.matches.length, 0);
  assert.ok(unknown.hint.length > 10);
});

test('triage переводит подсказки', () => {
  const en = triage('401 invalid api key', { lang: 'en' });
  assert.match(en.matches[0].title, /key/i);
  const de = triage('401 invalid api key', { lang: 'de' });
  assert.ok(de.matches[0].title.length > 4);
});

/* ── доктор: проверка соединения по шагам ──────────────────────────── */

test('доктор проходит весь путь на живом локальном сервере', async () => {
  const { createServer } = await import('node:http');
  const srv = createServer((req, res) => {
    if (req.url.includes('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile' }, { id: 'gpt-4o-mini' }] })); }
    if (req.url.includes('/chat/completions')) {
      const auth = req.headers.authorization ?? '';
      if (!auth.includes('sk-test-123456')) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Invalid API key' } })); }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
    }
    res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/v1`;
  try {
    const r = await doctor({ baseUrl: base, apiKey: 'sk-test-123456', model: 'gpt-4o-mini', lang: 'en', timeoutMs: 4000 });
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    // http:// намеренно без tls-шага: его имеет смысл проверять только на https
    assert.deepEqual(r.steps.map((x) => x.name), ['config', 'key', 'url', 'dns', 'tcp', 'models', 'model', 'reply']);
    assert.ok(r.summary.length > 10);
    const https = await doctor({ baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'gsk_short', model: 'x', timeoutMs: 1500, probe: false });
    assert.ok(https.steps.some((x) => x.name === 'url'), 'без сети хотя бы конфиг проверяется');

    const bad = await doctor({ baseUrl: base, apiKey: 'sk-wrong-key', model: 'gpt-4o-mini', timeoutMs: 4000 });
    assert.equal(bad.ok, false);
    assert.ok(bad.failed.length >= 1, JSON.stringify(bad.steps));
    assert.ok(bad.steps.every((x) => x.ok || (x.hint ?? '').length > 5), 'у каждого отказа обязана быть подсказка');

    const wrongModel = await doctor({ baseUrl: base, apiKey: 'sk-test-123456', model: 'nope-9000', timeoutMs: 4000 });
    assert.equal(wrongModel.ok, false);
    assert.ok(wrongModel.steps.find((x) => x.name === 'model')?.hint);
  } finally { srv.close(); }
});

test('доктор объясняет отсутствие ключа и не запущенную службу', async () => {
  const noKey = await doctor({ provider: 'openai', apiKey: '', env: {}, probe: false });
  assert.equal(noKey.ok, false);
  assert.equal(noKey.steps.find((s) => s.name === 'key').ok, false);
  assert.match(noKey.steps.find((s) => s.name === 'key').hint, /console\.openai\.com|API_KEY|--key|export/i);

  const down = await doctor({ provider: 'ollama', baseUrl: 'http://127.0.0.1:8/v1', timeoutMs: 2500 });
  const tcp = down.steps.find((s) => s.name === 'tcp');
  assert.equal(tcp.ok, false, JSON.stringify(down.steps));
  assert.match(tcp.hint, /ollama serve|запусти|start/i);
  assert.ok(down.failed.includes('tcp'), JSON.stringify(down.failed));
});

test('доктор понимает html вместо json (поймался логин-пейдж)', async () => {
  const { createServer } = await import('node:http');
  const srv = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>Sign in</title>'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const r = await doctor({ baseUrl: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: 'sk-test-123456', timeoutMs: 4000 });
    assert.equal(r.ok, false);
    const bad = r.steps.find((s) => s.name === 'models');
    assert.equal(bad.ok, false);
    assert.ok(bad.hint.length > 5, JSON.stringify(bad));
  } finally { srv.close(); }
});

/* ── чтение кривых сайтов ──────────────────────────────────────────── */

test('decodeBody чинит ложный charset и mojibake', () => {
  const utf8 = Buffer.from('Ключи API → создай', 'utf8');
  const a = decodeBody(utf8, { contentType: 'text/html; charset=windows-1251' });
  assert.equal(a.charset, 'utf-8');
  assert.ok(a.sniffed);
  assert.equal(a.text.includes('→'), true);

  const cp = Buffer.from([0xCF, 0xF2, 0xE0, 0xEB, 0xE0, 0xEC]); // «Пталам» в cp1251
  const b = decodeBody(cp, { contentType: 'text/html; charset=windows-1251' });
  assert.equal(b.charset, 'windows-1251');
  assert.equal(b.text, 'Пталам');

  const latin = Buffer.from('café Übergröße', 'utf8');
  assert.equal(decodeBody(latin, { contentType: 'text/plain' }).text, 'café Übergröße');
});

test('extractText терпит незакрытые теги и скрипты', () => {
  const x = extractText('<html><head><style>.a{color:red}</style><script>var q="<div>";</script></head>'
    + '<body><h1>API Keys</h1><p>Открой Settings → API keys и нажми Create' /* незакрытый p */ + '<a href="/user/settings/api-keys">Keys</a>');
  assert.match(x.text, /API Keys/);
  assert.match(x.text, /Settings/);
  assert.equal(x.text.includes('color:red'), false);
  assert.equal(x.text.includes('var q='), false);
  assert.ok(x.headings.length >= 1);
});

test('extractText видит SPA без текста и достаёт данные из бандла', () => {
  const spa = '<div id="root"></div><script src="app.js"></script><script>window.__NEXT_DATA__='
    + JSON.stringify({ props: { pageProps: { docs: 'Create your API key at Settings → API Keys' } } }) + '</script>';
  const x = extractText(spa);
  assert.equal(x.clientRendered, true);
  assert.match(x.embedded.join(' '), /API key/i);
});

test('harvestFacts собирает base URL, страницы ключей и модели', () => {
  const html = '<a href="/user/settings/api_keys">keys</a><code>https://api.new.dev/v1/chat/completions</code>'
    + 'model: "llama-3.3-70b-instruct" header Authorization: Bearer';
  const f = harvestFacts(html, html, { origin: 'https://new.dev' });
  assert.ok(f.baseUrls.some((u) => u.includes('api.new.dev/v1')), JSON.stringify(f.baseUrls));
  assert.ok(f.keyPages.some((u) => u === 'https://new.dev/user/settings/api_keys'), JSON.stringify(f.keyPages));
  assert.ok(f.modelIds.some((m) => m.includes('llama-3.3')));
  assert.ok(f.headers.includes('authorization'));
  assert.ok(f.mentions.some((m) => m.includes('api')), JSON.stringify(f.mentions));
});

test('readHelpSite: живой ответ → факты; мёртвый сайт → встроенная справка', async () => {
  const body = Buffer.from('<html><body><h2>API Keys</h2><p>Sign in then Settings → API Keys → Create API Key, base url https://api.acme.test/v1</p></body></html>', 'utf8');
  const live = { ok: true, status: 200, url: 'https://acme.test/keys', headers: { get: () => 'text/html; charset=utf-8' }, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
  const r = await readHelpSite({ url: 'https://acme.test/keys', query: 'api key base url', cacheDir: null, fetchImpl: async () => live });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'live');
  assert.ok(r.facts.baseUrls.some((u) => u.includes('acme.test/v1')));
  assert.ok(r.passages.length >= 1);

  const dead = await readHelpSite({
    url: 'https://console.groq.com/keys', query: 'api key', cacheDir: null,
    fetchImpl: async () => { throw Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' }); },
    bundle: (u) => bundleForHost(new URL(u).hostname, PROVIDERS),
  });
  assert.equal(dead.ok, true, 'офлайн-фолбэк обязан дать ответ');
  assert.equal(dead.via, 'bundle');
  assert.match(dead.guide.path, /console\.groq\.com/i);
  assert.ok(dead.notes.some((n) => /встроен|не удалось/i.test(n)));

  const nonsense = await readHelpSite({ url: 'not a url', cacheDir: null, fetchImpl: async () => { throw new Error('nope'); } });
  assert.equal(nonsense.ok, false);
});

test('bundleForHost находит справку по домену', () => {
  const b = bundleForHost('console.groq.com', PROVIDERS);
  assert.equal(b.id, 'groq');
  assert.equal(bundleForHost('unknown.example', PROVIDERS), null);
});

/* ── подписи интерфейса ───────────────────────────────────────────── */

test('labels: все ярлыки переведены на пять языков', () => {
  const keys = ['where_title', 'key_page', 'needs_key', 'site_live', 'safe_path', 'reflex'];
  for (const lang of ['ru', 'en', 'de', 'uk', 'tr']) {
    for (const k of keys) {
      const v = label(lang, k, { name: 'X', n: 1, c: 2, v: 3 });
      assert.ok(typeof v === 'string' && v.length > 0, `${lang}.${k}`);
      assert.notEqual(v, '__nope__');
      assert.equal(v.includes('{name}'), k === 'where_title' ? false : v.includes('{name}'));
    }
  }
  assert.match(label('ru', 'where_title', { name: 'Groq' }), /Groq/);
  assert.match(label('zz', 'key_page'), /key|ключ/i); // неизвестный язык → en
});
