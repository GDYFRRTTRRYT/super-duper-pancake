/**
 * Хелп-туториал: как создать конфигурацию с сервисом модели, где на сайте разработчика
 * лежит ключ, и что делать, если сайт кривой/нечитаемый. Тот же текст показывают
 * CLI (--help-config, --where) и вкладка «Помощь» в UI — и он же пишется в docs/HELP.md
 * (`npm run docs:help`), поэтому не расходится с кодом.
 */

import { PROVIDERS, PROVIDER_INDEX, findProviders, configFor, pathFor } from './providers.js';
import { RULES } from './triage.js';

const L = (lang, ru, en) => (lang === 'ru' ? ru : en);

export const CONFIG_SCHEMA = {
  file: 'faircraft.json (или roles/<name>.json)',
  fields: [
    { key: 'name', type: 'string', ru: 'имя агента в чате', en: 'agent name in chat' },
    { key: 'language', type: "'ru'|'en'|'de'|'uk'|'tr'", ru: 'язык промпта, отказов и озвучки', en: 'prompt/refusal/voice language' },
    { key: 'model', type: '{ url, model, api, keyEnv?, deployment? }', ru: 'основной мозг: base URL + id модели', en: 'main brain: base URL + model id' },
    { key: 'secondary', type: '{ enabled, baseUrl, model, apiKey, maxSteps, yieldOnRecovery }', ru: 'второй ИИ на случай офлайна', en: 'second mind used when the main one is offline' },
    { key: 'offlinePolicy', type: "'secondary'|'idle'|'fallback'", ru: 'что делать без мозга', en: 'behaviour without the brain' },
    { key: 'version', type: 'string', ru: 'версия Minecraft (1.8.9 … 26.4.1-rc-1, latest)', en: 'Minecraft version' },
    { key: 'speak_model', type: "'openai/tts-1/echo' | 'system'", ru: 'озвучка как в mindcraft', en: 'voice synthesis (mindcraft style)' },
    { key: 'tts', type: '{ enabled, engine, voiceDir, voiceTag }', ru: 'движок и папка реплик', en: 'TTS engine and clip library' },
    { key: 'role', type: '{ personality, kb }', ru: 'личность и база знаний', en: 'personality and knowledge base' },
    { key: 'policy', type: '{ modelMovement, approachLimit, allowPvp }', ru: 'что разрешено агенту', en: 'what the agent may do' },
    { key: 'rules', type: '{ reach: { block, entity }, … }', ru: 'правила гейта (по умолчанию ванильные версии)', en: 'gate rules (vanilla by version)' },
    { key: 'search', type: '{ enabled, allowHosts, cacheDir }', ru: 'веб-поиск туториалов', en: 'tutorial web search' },
  ],
  env: [
    { key: 'LLM_API_KEY', ru: 'ключ основного мозга (у сервиса может своё имя — см. таблицу)', en: 'main brain key (vendors have their own names — see table)' },
    { key: 'LLM_BASE_URL', ru: 'base URL вида https://api.example.com/v1', en: 'base URL like https://api.example.com/v1' },
    { key: 'LLM_MODEL', ru: 'id модели из GET <base>/models', en: 'model id from GET <base>/models' },
    { key: 'FAIRCRAFT_LANGUAGE', ru: 'язык по умолчанию', en: 'default language' },
    { key: 'TTS_BASE_URL / TTS_API_KEY', ru: 'отдельный TTS-сервер', en: 'separate TTS server' },
    { key: 'FAIRCRAFT_MC_HOST / _PORT / _VERSION', ru: 'адрес сервера Minecraft для live-тестов', en: 'Minecraft server for live tests' },
  ],
};

/** большой markdown-туториал */
export function configGuide({ lang = 'ru', provider = null } = {}) {
  const p = provider ? findProviders(provider, 1)[0] : null;
  const out = [];

  out.push(`# ${L(lang, 'Как настроить faircraft: конфигурация + сервис модели', 'How to configure faircraft: config + model service')}`);
  out.push('');
  out.push(L(lang,
    'Три слоя, которые нужно согласовать: **(1) кто мозг** (сервис модели: base URL, ключ, id), **(2) что агенту можно** (правила гейта, политика движения), **(3) что делает без мозга** (offlinePolicy / второй ИИ).',
    'Three layers to line up: **(1) the brain** (vendor: base URL, key, model id), **(2) what is allowed** (gate rules, movement policy), **(3) what happens offline** (offlinePolicy / secondary mind).'));
  out.push('');

  out.push(`## 1. ${L(lang, 'Минимальная конфигурация', 'Minimal configuration')}`);
  out.push('');
  out.push('```bash');
  out.push('# облачный сервис (OpenAI-совместимый)');
  out.push('export LLM_BASE_URL=https://api.groq.com/openai/v1');
  out.push('export LLM_API_KEY=gsk_…                 # где взять: --where groq');
  out.push('export LLM_MODEL=llama-3.3-70b-versatile # только из GET /models');
  out.push('node src/cli.js --host localhost --goal "добыть 8 iron_ore"');
  out.push('');
  out.push('# локальная модель — ключ не нужен');
  out.push('node src/cli.js --host localhost --base http://127.0.0.1:11434/v1 --model qwen2.5-coder:7b');
  out.push('```');
  out.push('');
  out.push(L(lang, 'Файл конфигурации (то же самое, удобнее для команды):', 'The config file (same thing, better for a team):'));
  out.push('');
  out.push('```json');
  out.push(JSON.stringify({
    name: 'andy', language: 'ru', version: '1.21.6',
    model: { url: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', api: 'openai', keyEnv: 'LLM_API_KEY' },
    offlinePolicy: 'secondary',
    secondary: { enabled: true, baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:7b', maxSteps: 120, yieldOnRecovery: true },
    tts: { enabled: true, engine: 'auto', voiceDir: 'voices' },
    policy: { modelMovement: false, approachLimit: 16, allowPvp: true },
    search: { enabled: true, allowHosts: ['minecraft.wiki', 'reddit.com', 'youtube.com'] },
  }, null, 2));
  out.push('```');
  out.push('');
  out.push('```js');
  out.push(L(lang, '// или прямо в коде', '// or straight in code'));
  out.push(`import { createStack } from 'faircraft';
const stack = createStack({
  host: 'localhost', version: '1.21.6', language: 'ru',
  baseUrl: process.env.LLM_BASE_URL, apiKey: process.env.LLM_API_KEY, model: process.env.LLM_MODEL,
  offlinePolicy: 'secondary',
  secondary: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:7b' },
});
await stack.agent.handle('построй укрытие и добудь железа');`);
  out.push('```');
  out.push('');

  out.push(`## 2. ${L(lang, 'Где на сайте разработчика лежит ключ', 'Where the key lives on the vendor site')}`);
  out.push('');
  out.push(L(lang,
    'Порядок поиска, который работает почти на любом портале: **API keys → Tokens → Credentials → Access → Developer → Integrations**. Быстрее всего — прямые пути:',
    'The lookup order that works on almost every portal: **API keys → Tokens → Credentials → Access → Developer → Integrations**. Direct paths are faster:'));
  out.push('');
  out.push('```');
  out.push('/settings/api-keys   /user/settings/api_keys   /settings/keys');
  out.push('/account/apikeys     /settings/security/api-keys   /profile/api-keys');
  out.push('/api-keys            /settings/tokens              /developer/keys');
  out.push('```');
  out.push('');
  out.push(L(lang, 'Готовые маршруты по сервисам (CLI: `--where <id>`):', 'Per-service routes (CLI: `--where <id>`):'));
  out.push('');
  out.push('| ' + L(lang, 'сервис', 'service') + ' | ' + L(lang, 'тип', 'kind') + ' | ' + L(lang, 'где ключ', 'key location') + ' | ' + L(lang, 'base URL', 'base URL') + ' |');
  out.push('|---|---|---|---|');
  for (const x of PROVIDERS) {
    out.push(`| \`${x.id}\` ${x.name} | ${x.kind}${x.offline ? ' · ' + L(lang, 'без ключа', 'no key') : ''} | ${x.keyPage.includes('http') ? `[${L(lang, 'открыть', 'open')}](${x.keyPage})` : L(lang, x.keyPage, 'see steps')} | \`${x.baseUrl || '—'}\` |`);
  }
  out.push('');

  if (p) out.push(providerSection(p, lang));

  out.push(`## 3. ${L(lang, 'Проверка за 20 секунд', 'A 20-second check')}`);
  out.push('');
  out.push('```bash');
  out.push('node src/cli.js --doctor openai      # DNS → TCP/TLS → /models → 1 тестовый ответ');
  out.push('node src/cli.js --config-show groq   # готовый env + profile JSON + CLI-строка');
  out.push('node src/cli.js --triage "401 Unauthorized"');
  out.push('node src/cli.js --site https://console.groq.com/docs/authentication --query "api key"');
  out.push('```');
  out.push('');

  out.push(`## 4. ${L(lang, 'Если сайт разработчика кривой (легкий хелп)', 'When the vendor site is broken (light help)')}`);
  out.push('');
  out.push(L(lang,
    'faircraft читает страницы устойчиво: угадывает кодировку (utf-8 / cp1251 / latin1), чинит mojibake, режет незакрытые теги, **достаёт текст из JS-бандлов SPA** (`__NEXT_DATA__`, `self.__next_f`, `application/json`), вытаскивает base URL / пути к разделу ключей / имена моделей из разметки. Если текст всё же не читается — он честно говорит об этом и переключается на встроенную справку:',
    'faircraft reads pages defensively: it guesses the charset (utf-8 / cp1251 / latin1), repairs mojibake, tolerates unclosed tags, **extracts text out of SPA JS bundles** (`__NEXT_DATA__`, `self.__next_f`, `application/json`), and harvests base URLs / key-section paths / model ids from markup. When the page still yields nothing it says so and falls back to the built-in guide:'));
  out.push('');
  out.push('```');
  out.push('$ node src/cli.js --site some-ai.dev/docs --query "api key"');
  out.push('  ! страница рендерится JS-ом: текста почти нет');
  out.push('  · отдаю встроенную справку по some-ai (из src/help/providers.js)');
  out.push('  ключ: some-ai.dev/settings/api-keys · baseUrl: https://api.some-ai.dev/v1');
  out.push('```');
  out.push('');
  out.push(L(lang, 'Лестница запасных вариантов (по возрастанию effort):', 'Fallback ladder (cheapest first):'));
  out.push('');
  out.push('1. ' + L(lang, '`GET <base>/models` — самый надёжный источник имён моделей.', '`GET <base>/models` — the most reliable source of model ids.'));
  out.push('2. ' + L(lang, 'прямые пути раздела ключей (список выше) вместо навигации сайта.', 'direct key-section paths (list above) instead of site navigation.'));
  out.push('3. ' + L(lang, '`--site <url>` с кэшем: битый HTML всё равно даёт текст и ссылки.', '`--site <url>` with cache: broken HTML still yields text and links.'));
  out.push('4. ' + L(lang, 'встроенная справка `--where <provider>` (работает без сети).', 'built-in guide `--where <provider>` (works offline).'));
  out.push('5. ' + L(lang, '`--doctor <provider>` — покажет, на каком именно шаге падает (DNS/TCP/TLS/HTTP/JSON).', '`--doctor <provider>` — pinpoints the failing step (DNS/TCP/TLS/HTTP/JSON).'));
  out.push('');

  out.push(`## 5. ${L(lang, 'Частые ошибки и что делать', 'Common errors and fixes')}`);
  out.push('');
  for (const r of RULES) {
    out.push(`- **${r.title[lang] ?? r.title.ru}** — ${(r.do.find(Boolean)?.[lang] ?? '').slice(0, 160)}`);
  }
  out.push('');

  out.push(`## 6. ${L(lang, 'Второй мозг и озвучка в конфигурации', 'Second brain and voice in the config')}`);
  out.push('');
  out.push(L(lang,
    'Пока основной сервис недоступен, `offlinePolicy: "secondary"` включает второй интеллект: он строит дерево задач/крафта, обходит опасности и доделывает цель. Ему можно дать **другую** модель (обычно локальную и дешёвую) — тогда агент работает даже без интернета. `secondary: { enabled: false }` возвращает строгий режим «ничего не делаем и молчим».',
    'While the main service is down, `offlinePolicy: "secondary"` turns on the second mind: it builds the task/craft tree, avoids hazards and finishes the goal. It can use a **different** model (usually local and cheap), so the agent keeps working with no internet at all. `secondary: { enabled: false }` restores the strict “do nothing, stay silent” mode.'));
  out.push('');
  out.push('```bash');
  out.push('node src/cli.js --offline secondary --secondary-base http://127.0.0.1:11434/v1 --secondary-model qwen2.5-coder:7b');
  out.push('node src/cli.js --offline idle     # никакой самодеятельности');
  out.push('npm run voices:make -- --lang ru,en --engine auto');
  out.push('```');
  out.push('');
  out.push(L(lang, 'Полный список опций: `node src/cli.js --help`. Схема конфигурации — ниже.', 'All options: `node src/cli.js --help`. The config schema is below.'));
  out.push('');
  out.push(schemaTable(lang));
  return out.join('\n');
}

function providerSection(x, lang) {
  const steps = (x.steps?.[lang] ?? x.steps?.ru ?? []);
  return [
    `### ${x.name} (\`${x.id}\`)`,
    '',
    `**${L(lang, 'Главная', 'Home')}**: ${x.site || '—'} · **${L(lang, 'Страница ключа', 'Key page')}**: ${x.keyPage}`,
    `**${L(lang, 'Путь по интерфейсу', 'Interface path')}**: ${x.path}`,
    `**${L(lang, 'Base URL', 'Base URL')}**: \`${x.baseUrl || '—'}\` · **${L(lang, 'env', 'env')}**: \`${x.keyEnv}\` · **auth**: \`${x.auth}\` · OpenAI-совместимый: ${x.compatible ? 'да/yes' : 'нет/no'}`,
    '',
    steps.map((s, i) => `${i + 1}. ${s}`).join('\n'),
    '',
    `**${L(lang, 'Проверка', 'Verify')}**: \`${x.verify}\``,
    x.models?.length ? `**${L(lang, 'Примеры моделей', 'Model examples')}**: ${x.models.map((m) => '`' + m + '`').join(', ')}` : '',
    (x.pitfalls ?? []).length ? `**${L(lang, 'Что обычно ломается', 'What usually breaks')}**:\n` + x.pitfalls.map((t) => `- ${t}`).join('\n') : '',
    '',
  ].filter(Boolean).join('\n');
}

function schemaTable(lang) {
  const rows = CONFIG_SCHEMA.fields.map((f) => `| \`${f.key}\` | ${f.type} | ${f[lang] ?? f.ru} |`);
  const env = CONFIG_SCHEMA.env.map((e) => `| \`${e.key}\` | ${e[lang] ?? e.ru} |`);
  return [
    `### ${L(lang, 'Поля конфигурации', 'Config fields')}`,
    '',
    `| ${L(lang, 'поле', 'field')} | ${L(lang, 'тип', 'type')} | ${L(lang, 'зачем', 'why')} |`,
    '|---|---|---|',
    ...rows,
    '',
    `### ${L(lang, 'Переменные окружения', 'Environment variables')}`,
    '',
    `| ${L(lang, 'переменная', 'var')} | ${L(lang, 'смысл', 'meaning')} |`,
    '|---|---|',
    ...env,
  ].join('\n');
}

/** короткая карточка «где ключ» для UI/CLI */
export function whereCard(idOrName, { lang = 'ru' } = {}) {
  const x = findProviders(idOrName, 1)[0];
  if (!x) return { ok: false, error: L(lang, `неизвестный сервис «${idOrName}»`, `unknown service "${idOrName}"`), ids: PROVIDERS.map((v) => v.id) };
  return {
    ok: true, id: x.id, name: x.name, kind: x.kind, offline: Boolean(x.offline),
    site: x.site, keyPage: x.keyPage, path: pathFor(x, lang), pathRu: x.path, baseUrl: x.baseUrl, keyEnv: x.keyEnv,
    auth: x.auth, compatible: x.compatible, docs: x.docs, modelList: x.modelList,
    steps: x.steps?.[lang] ?? x.steps?.ru ?? [], models: x.models, pitfalls: x.pitfalls ?? [],
    verify: x.verify, needsKey: !x.offline, config: configFor(x.id).profile,
  };
}

export const providerCount = () => PROVIDERS.length;
export { PROVIDER_INDEX };
