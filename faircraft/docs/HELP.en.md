<!-- сгенерировано: npm run docs:help (21 сервисов) — не правь руками -->

# How to configure faircraft: config + model service

Three layers to line up: **(1) the brain** (vendor: base URL, key, model id), **(2) what is allowed** (gate rules, movement policy), **(3) what happens offline** (offlinePolicy / secondary mind).

## 1. Minimal configuration

```bash
# облачный сервис (OpenAI-совместимый)
export LLM_BASE_URL=https://api.groq.com/openai/v1
export LLM_API_KEY=gsk_…                 # где взять: --where groq
export LLM_MODEL=llama-3.3-70b-versatile # только из GET /models
node src/cli.js --host localhost --goal "добыть 8 iron_ore"

# локальная модель — ключ не нужен
node src/cli.js --host localhost --base http://127.0.0.1:11434/v1 --model qwen2.5-coder:7b
```

The config file (same thing, better for a team):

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
// or straight in code
import { createStack } from 'faircraft';
const stack = createStack({
  host: 'localhost', version: '1.21.6', language: 'ru',
  baseUrl: process.env.LLM_BASE_URL, apiKey: process.env.LLM_API_KEY, model: process.env.LLM_MODEL,
  offlinePolicy: 'secondary',
  secondary: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:7b' },
});
await stack.agent.handle('построй укрытие и добудь железа');
```

## 2. Where the key lives on the vendor site

The lookup order that works on almost every portal: **API keys → Tokens → Credentials → Access → Developer → Integrations**. Direct paths are faster:

```
/settings/api-keys   /user/settings/api_keys   /settings/keys
/account/apikeys     /settings/security/api-keys   /profile/api-keys
/api-keys            /settings/tokens              /developer/keys
```

Per-service routes (CLI: `--where <id>`):

| service | kind | key location | base URL |
|---|---|---|---|
| `openai` OpenAI | cloud | [open](https://platform.openai.com/api-keys) | `https://api.openai.com/v1` |
| `anthropic` Anthropic (Claude) | cloud | [open](https://console.anthropic.com/settings/keys) | `https://api.anthropic.com/v1` |
| `google` Google AI Studio (Gemini) | cloud | [open](https://aistudio.google.com/apikey) | `https://generativelanguage.googleapis.com/v1beta/openai` |
| `groq` Groq (LPU, очень быстро) | cloud | [open](https://console.groq.com/keys) | `https://api.groq.com/openai/v1` |
| `mistral` Mistral La Plateforme | cloud | [open](https://console.mistral.ai/user/api-keys) | `https://api.mistral.ai/v1` |
| `deepseek` DeepSeek | cloud | [open](https://platform.deepseek.com/api_keys) | `https://api.deepseek.com/v1` |
| `openrouter` OpenRouter (агрегатор 300+ моделей) | proxy | [open](https://openrouter.ai/settings/keys) | `https://openrouter.ai/api/v1` |
| `together` Together AI | cloud | [open](https://api.together.xyz/settings/api-keys) | `https://api.together.xyz/v1` |
| `fireworks` Fireworks AI | cloud | [open](https://app.fireworks.ai/settings/users/api-keys) | `https://api.fireworks.ai/inference/v1` |
| `cerebras` Cerebras Inference | cloud | [open](https://cloud.cerebras.ai) | `https://api.cerebras.ai/v1` |
| `xai` xAI (Grok) | cloud | [open](https://console.x.ai) | `https://api.x.ai/v1` |
| `sambanova` SambaNova | cloud | [open](https://cloud.sambanova.ai/apis) | `https://api.sambanova.ai/v1` |
| `huggingface` Hugging Face Inference Providers | proxy | [open](https://huggingface.co/settings/tokens) | `https://router.huggingface.co/v1` |
| `github-models` GitHub Models | proxy | [open](https://github.com/settings/personal-access-tokens) | `https://models.github.ai/inference` |
| `azure-openai` Azure OpenAI | enterprise | [open](https://portal.azure.com/#view/Microsoft_Azure_ProjectOxford/CognitiveServicesHub/~/OpenAI) | `https://<resource>.openai.azure.com/openai/v1` |
| `ollama` Ollama (локально) | local · no key | see steps | `http://127.0.0.1:11434/v1` |
| `lmstudio` LM Studio (локально, GUI) | local · no key | see steps | `http://127.0.0.1:1234/v1` |
| `llamacpp` llama.cpp server | local · no key | see steps | `http://127.0.0.1:8080/v1` |
| `vllm` vLLM (свой GPU-сервер) | local · no key | see steps | `http://127.0.0.1:8000/v1` |
| `koboldcpp` KoboldCpp | local · no key | see steps | `http://127.0.0.1:5001/v1` |
| `custom` Любой OpenAI-совместимый endpoint | cloud | see steps | `—` |

## 3. A 20-second check

```bash
node src/cli.js --doctor openai      # DNS → TCP/TLS → /models → 1 тестовый ответ
node src/cli.js --config-show groq   # готовый env + profile JSON + CLI-строка
node src/cli.js --triage "401 Unauthorized"
node src/cli.js --site https://console.groq.com/docs/authentication --query "api key"
```

## 4. When the vendor site is broken (light help)

faircraft reads pages defensively: it guesses the charset (utf-8 / cp1251 / latin1), repairs mojibake, tolerates unclosed tags, **extracts text out of SPA JS bundles** (`__NEXT_DATA__`, `self.__next_f`, `application/json`), and harvests base URLs / key-section paths / model ids from markup. When the page still yields nothing it says so and falls back to the built-in guide:

```
$ node src/cli.js --site some-ai.dev/docs --query "api key"
  ! страница рендерится JS-ом: текста почти нет
  · отдаю встроенную справку по some-ai (из src/help/providers.js)
  ключ: some-ai.dev/settings/api-keys · baseUrl: https://api.some-ai.dev/v1
```

Fallback ladder (cheapest first):

1. `GET <base>/models` — the most reliable source of model ids.
2. direct key-section paths (list above) instead of site navigation.
3. `--site <url>` with cache: broken HTML still yields text and links.
4. built-in guide `--where <provider>` (works offline).
5. `--doctor <provider>` — pinpoints the failing step (DNS/TCP/TLS/HTTP/JSON).

## 5. Common errors and fixes

- **Key rejected (401)** — Re-create the key in the API-keys section.
- **Forbidden (403)** — Check the org/project in the site header and re-create the key there.
- **Billing or quota (402, insufficient_quota)** — Open Billing/Usage on the vendor site — it shows balance vs limits.
- **Rate limited (429)** — Shorten history and keep the compact prompt: cache + LRU are built in.
- **No such model (404 / model_not_found)** — Run `node src/cli.js --doctor <provider>` to list real ids from /models.
- **Nothing listening (ECONNREFUSED)** — Ollama: `ollama serve` usually autostarts; check `curl -s localhost:11434/v1/models`.
- **DNS failure (ENOTFOUND)** — Compare baseUrl with the vendor “Endpoints” page (--where <provider>).
- **TLS certificate problem** — Self-hosted: set NODE_EXTRA_CA_CERTS=ca.pem or serve http:// on 127.0.0.1.
- **Timeout** — Raise timeoutMs or enable streaming (stream: true).
- **HTML instead of JSON** — baseUrl must be a path like /v1 (e.g. https://api.groq.com/openai/v1).
- **CORS (browser/Electron)** — faircraft UI calls the vendor from the main process (IPC) or via the local bridge (`npm run ui`), never from the window.
- **Empty answer / safety filter** — Raise max_tokens; remove filter-triggering words.
- **Context too long** — Shrink history or keep the compact command list.
- **Service down (5xx)** — Look for “Status”/“System status” in the vendor site footer.
- **Key not set** — Export in the same shell: export LLM_API_KEY=sk-… (Windows: $env:).
- **Stream interrupted** — Disable streaming for a test: `stream:false` / `--no-stream`.
- **Vendor site is unreadable** — faircraft falls back to the built-in guide: `--where <provider>`.

## 6. Second brain and voice in the config

While the main service is down, `offlinePolicy: "secondary"` turns on the second mind: it builds the task/craft tree, avoids hazards and finishes the goal. It can use a **different** model (usually local and cheap), so the agent keeps working with no internet at all. `secondary: { enabled: false }` restores the strict “do nothing, stay silent” mode.

```bash
node src/cli.js --offline secondary --secondary-base http://127.0.0.1:11434/v1 --secondary-model qwen2.5-coder:7b
node src/cli.js --offline idle     # никакой самодеятельности
npm run voices:make -- --lang ru,en --engine auto
```

All options: `node src/cli.js --help`. The config schema is below.

### Config fields

| field | type | why |
|---|---|---|
| `name` | string | agent name in chat |
| `language` | 'ru'|'en'|'de'|'uk'|'tr' | prompt/refusal/voice language |
| `model` | { url, model, api, keyEnv?, deployment? } | main brain: base URL + model id |
| `secondary` | { enabled, baseUrl, model, apiKey, maxSteps, yieldOnRecovery } | second mind used when the main one is offline |
| `offlinePolicy` | 'secondary'|'idle'|'fallback' | behaviour without the brain |
| `version` | string | Minecraft version |
| `speak_model` | 'openai/tts-1/echo' | 'system' | voice synthesis (mindcraft style) |
| `tts` | { enabled, engine, voiceDir, voiceTag } | TTS engine and clip library |
| `role` | { personality, kb } | personality and knowledge base |
| `policy` | { modelMovement, approachLimit, allowPvp } | what the agent may do |
| `rules` | { reach: { block, entity }, … } | gate rules (vanilla by version) |
| `search` | { enabled, allowHosts, cacheDir } | tutorial web search |

### Environment variables

| var | meaning |
|---|---|
| `LLM_API_KEY` | main brain key (vendors have their own names — see table) |
| `LLM_BASE_URL` | base URL like https://api.example.com/v1 |
| `LLM_MODEL` | model id from GET <base>/models |
| `FAIRCRAFT_LANGUAGE` | default language |
| `TTS_BASE_URL / TTS_API_KEY` | separate TTS server |
| `FAIRCRAFT_MC_HOST / _PORT / _VERSION` | Minecraft server for live tests |
