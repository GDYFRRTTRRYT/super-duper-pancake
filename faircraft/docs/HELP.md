<!-- сгенерировано: npm run docs:help (21 сервисов) — не правь руками -->

# Как настроить faircraft: конфигурация + сервис модели

Три слоя, которые нужно согласовать: **(1) кто мозг** (сервис модели: base URL, ключ, id), **(2) что агенту можно** (правила гейта, политика движения), **(3) что делает без мозга** (offlinePolicy / второй ИИ).

## 1. Минимальная конфигурация

```bash
# облачный сервис (OpenAI-совместимый)
export LLM_BASE_URL=https://api.groq.com/openai/v1
export LLM_API_KEY=gsk_…                 # где взять: --where groq
export LLM_MODEL=llama-3.3-70b-versatile # только из GET /models
node src/cli.js --host localhost --goal "добыть 8 iron_ore"

# локальная модель — ключ не нужен
node src/cli.js --host localhost --base http://127.0.0.1:11434/v1 --model qwen2.5-coder:7b
```

Файл конфигурации (то же самое, удобнее для команды):

```json
{
  "name": "andy",
  "language": "ru",
  "version": "1.21.6",
  "model": {
    "url": "https://api.groq.com/openai/v1",
    "model": "llama-3.3-70b-versatile",
    "api": "openai",
    "keyEnv": "LLM_API_KEY"
  },
  "offlinePolicy": "secondary",
  "secondary": {
    "enabled": true,
    "baseUrl": "http://127.0.0.1:11434/v1",
    "model": "qwen2.5-coder:7b",
    "maxSteps": 120,
    "yieldOnRecovery": true
  },
  "tts": {
    "enabled": true,
    "engine": "auto",
    "voiceDir": "voices"
  },
  "policy": {
    "modelMovement": false,
    "approachLimit": 16,
    "allowPvp": true
  },
  "search": {
    "enabled": true,
    "allowHosts": [
      "minecraft.wiki",
      "reddit.com",
      "youtube.com"
    ]
  }
}
```

```js
// или прямо в коде
import { createStack } from 'faircraft';
const stack = createStack({
  host: 'localhost', version: '1.21.6', language: 'ru',
  baseUrl: process.env.LLM_BASE_URL, apiKey: process.env.LLM_API_KEY, model: process.env.LLM_MODEL,
  offlinePolicy: 'secondary',
  secondary: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:7b' },
});
await stack.agent.handle('построй укрытие и добудь железа');
```

## 2. Где на сайте разработчика лежит ключ

Порядок поиска, который работает почти на любом портале: **API keys → Tokens → Credentials → Access → Developer → Integrations**. Быстрее всего — прямые пути:

```
/settings/api-keys   /user/settings/api_keys   /settings/keys
/account/apikeys     /settings/security/api-keys   /profile/api-keys
/api-keys            /settings/tokens              /developer/keys
```

Готовые маршруты по сервисам (CLI: `--where <id>`):

| сервис | тип | где ключ | base URL |
|---|---|---|---|
| `openai` OpenAI | cloud | [открыть](https://platform.openai.com/api-keys) | `https://api.openai.com/v1` |
| `anthropic` Anthropic (Claude) | cloud | [открыть](https://console.anthropic.com/settings/keys) | `https://api.anthropic.com/v1` |
| `google` Google AI Studio (Gemini) | cloud | [открыть](https://aistudio.google.com/apikey) | `https://generativelanguage.googleapis.com/v1beta/openai` |
| `groq` Groq (LPU, очень быстро) | cloud | [открыть](https://console.groq.com/keys) | `https://api.groq.com/openai/v1` |
| `mistral` Mistral La Plateforme | cloud | [открыть](https://console.mistral.ai/user/api-keys) | `https://api.mistral.ai/v1` |
| `deepseek` DeepSeek | cloud | [открыть](https://platform.deepseek.com/api_keys) | `https://api.deepseek.com/v1` |
| `openrouter` OpenRouter (агрегатор 300+ моделей) | proxy | [открыть](https://openrouter.ai/settings/keys) | `https://openrouter.ai/api/v1` |
| `together` Together AI | cloud | [открыть](https://api.together.xyz/settings/api-keys) | `https://api.together.xyz/v1` |
| `fireworks` Fireworks AI | cloud | [открыть](https://app.fireworks.ai/settings/users/api-keys) | `https://api.fireworks.ai/inference/v1` |
| `cerebras` Cerebras Inference | cloud | [открыть](https://cloud.cerebras.ai) | `https://api.cerebras.ai/v1` |
| `xai` xAI (Grok) | cloud | [открыть](https://console.x.ai) | `https://api.x.ai/v1` |
| `sambanova` SambaNova | cloud | [открыть](https://cloud.sambanova.ai/apis) | `https://api.sambanova.ai/v1` |
| `huggingface` Hugging Face Inference Providers | proxy | [открыть](https://huggingface.co/settings/tokens) | `https://router.huggingface.co/v1` |
| `github-models` GitHub Models | proxy | [открыть](https://github.com/settings/personal-access-tokens) | `https://models.github.ai/inference` |
| `azure-openai` Azure OpenAI | enterprise | [открыть](https://portal.azure.com/#view/Microsoft_Azure_ProjectOxford/CognitiveServicesHub/~/OpenAI) | `https://<resource>.openai.azure.com/openai/v1` |
| `ollama` Ollama (локально) | local · без ключа | не нужен — ключа нет | `http://127.0.0.1:11434/v1` |
| `lmstudio` LM Studio (локально, GUI) | local · без ключа | не нужен | `http://127.0.0.1:1234/v1` |
| `llamacpp` llama.cpp server | local · без ключа | не нужен | `http://127.0.0.1:8080/v1` |
| `vllm` vLLM (свой GPU-сервер) | local · без ключа | не нужен (или свой --api-key) | `http://127.0.0.1:8000/v1` |
| `koboldcpp` KoboldCpp | local · без ключа | не нужен | `http://127.0.0.1:5001/v1` |
| `custom` Любой OpenAI-совместимый endpoint | cloud | ищи на сайте разработчика раздел «API keys» / «Tokens» / «Credentials» | `—` |

## 3. Проверка за 20 секунд

```bash
node src/cli.js --doctor openai      # DNS → TCP/TLS → /models → 1 тестовый ответ
node src/cli.js --config-show groq   # готовый env + profile JSON + CLI-строка
node src/cli.js --triage "401 Unauthorized"
node src/cli.js --site https://console.groq.com/docs/authentication --query "api key"
```

## 4. Если сайт разработчика кривой (легкий хелп)

faircraft читает страницы устойчиво: угадывает кодировку (utf-8 / cp1251 / latin1), чинит mojibake, режет незакрытые теги, **достаёт текст из JS-бандлов SPA** (`__NEXT_DATA__`, `self.__next_f`, `application/json`), вытаскивает base URL / пути к разделу ключей / имена моделей из разметки. Если текст всё же не читается — он честно говорит об этом и переключается на встроенную справку:

```
$ node src/cli.js --site some-ai.dev/docs --query "api key"
  ! страница рендерится JS-ом: текста почти нет
  · отдаю встроенную справку по some-ai (из src/help/providers.js)
  ключ: some-ai.dev/settings/api-keys · baseUrl: https://api.some-ai.dev/v1
```

Лестница запасных вариантов (по возрастанию effort):

1. `GET <base>/models` — самый надёжный источник имён моделей.
2. прямые пути раздела ключей (список выше) вместо навигации сайта.
3. `--site <url>` с кэшем: битый HTML всё равно даёт текст и ссылки.
4. встроенная справка `--where <provider>` (работает без сети).
5. `--doctor <provider>` — покажет, на каком именно шаге падает (DNS/TCP/TLS/HTTP/JSON).

## 5. Частые ошибки и что делать

- **Ключ не принят (401)** — Пересоздай ключ: раздел API keys на сайте разработчика → «Create/Revoke».
- **Доступ запрещён (403)** — Проверь организацию/проект в шапке сайта и создай ключ заново в нужном месте.
- **Деньги/квота (402, insufficient_quota)** — Зайди в Billing/Usage на сайте разработчика: там видно, исчерпан ли баланс или включён лимит.
- **Слишком часто (429)** — Уменьшай длину истории и включи компактный промпт: у agent есть сжатие и кэш LRU.
- **Нет такой модели (404 / model_not_found)** — Выполни `node src/cli.js --doctor <provider>` — он спросит /models и покажет настоящие имена.
- **Сервер не слушает (ECONNREFUSED)** — Ollama: `ollama serve` обычно стартует сам; проверь `curl -s localhost:11434/v1/models`.
- **Домен не резолвится (ENOTFOUND)** — Сверь baseUrl со страницей «Endpoints» на сайте разработчика (--where <provider>).
- **Сертификат (TLS)** — Для self-hosted: поставь NODE_EXTRA_CA_CERTS=ca.pem или запускай по http:// на 127.0.0.1.
- **Таймаут** — Увеличь `timeoutMs` в createStack({ transport }) или поставь стриминг (stream: true).
- **HTML вместо JSON** — В baseUrl должен быть путь вида /v1 (пример: https://api.groq.com/openai/v1).
- **CORS (браузер/Electron)** — В UI faircraft запросы идут через main-процесс (IPC) или через локальный мост `npm run ui`, а не из окна.
- **Пустой ответ / филtrer безопасности** — Подними max_tokens и убери из промпта слова-триггеры фильтров (у faircraft они и так не нужны).
- **Слишком длинный контекст** — Уменьши историю (`--history N`) или включи компактный режим команд (`toolsVerbose: false`).
- **Сервис лежит (5xx)** — Статус-страница разработчика: ищи «Status»/«System status» в футере сайта.
- **Ключ не задан** — Экспортируй в том же терминале: export LLM_API_KEY=sk-… (Windows: set / $env:).
- **Стриминг оборвался** — Для теста выключи стриминг: `createStack({ stream: false })` или `--no-stream` в CLI.
- **Сайт разработчика не читается** — faircraft сам переключится на встроенную справку: `node src/cli.js --where <provider>`.

## 6. Второй мозг и озвучка в конфигурации

Пока основной сервис недоступен, `offlinePolicy: "secondary"` включает второй интеллект: он строит дерево задач/крафта, обходит опасности и доделывает цель. Ему можно дать **другую** модель (обычно локальную и дешёвую) — тогда агент работает даже без интернета. `secondary: { enabled: false }` возвращает строгий режим «ничего не делаем и молчим».

```bash
node src/cli.js --offline secondary --secondary-base http://127.0.0.1:11434/v1 --secondary-model qwen2.5-coder:7b
node src/cli.js --offline idle     # никакой самодеятельности
npm run voices:make -- --lang ru,en --engine auto
```

Полный список опций: `node src/cli.js --help`. Схема конфигурации — ниже.

### Поля конфигурации

| поле | тип | зачем |
|---|---|---|
| `name` | string | имя агента в чате |
| `language` | 'ru'|'en'|'de'|'uk'|'tr' | язык промпта, отказов и озвучки |
| `model` | { url, model, api, keyEnv?, deployment? } | основной мозг: base URL + id модели |
| `secondary` | { enabled, baseUrl, model, apiKey, maxSteps, yieldOnRecovery } | второй ИИ на случай офлайна |
| `offlinePolicy` | 'secondary'|'idle'|'fallback' | что делать без мозга |
| `version` | string | версия Minecraft (1.8.9 … 26.4.1-rc-1, latest) |
| `speak_model` | 'openai/tts-1/echo' | 'system' | озвучка как в mindcraft |
| `tts` | { enabled, engine, voiceDir, voiceTag } | движок и папка реплик |
| `role` | { personality, kb } | личность и база знаний |
| `policy` | { modelMovement, approachLimit, allowPvp } | что разрешено агенту |
| `rules` | { reach: { block, entity }, … } | правила гейта (по умолчанию ванильные версии) |
| `search` | { enabled, allowHosts, cacheDir } | веб-поиск туториалов |

### Переменные окружения

| переменная | смысл |
|---|---|
| `LLM_API_KEY` | ключ основного мозга (у сервиса может своё имя — см. таблицу) |
| `LLM_BASE_URL` | base URL вида https://api.example.com/v1 |
| `LLM_MODEL` | id модели из GET <base>/models |
| `FAIRCRAFT_LANGUAGE` | язык по умолчанию |
| `TTS_BASE_URL / TTS_API_KEY` | отдельный TTS-сервер |
| `FAIRCRAFT_MC_HOST / _PORT / _VERSION` | адрес сервера Minecraft для live-тестов |
