/**
 * Диагностика ошибок подключения: текст ошибки (из лога, CLI или UI) → что произошло,
 * что делать, где на сайте разработчика это лежит. Специально покрывает и «кривые»
 * случаи: HTML вместо JSON, пустые ответы, SPA-страницы, самоподписанные сертификаты.
 */

const fix = (ru, en, extra = {}) => ({ ru, en, ...extra });

/** @type {{match:RegExp, id:string, title:{ru:string,en:string}, why:{ru:string,en:string}, do:fix[], provider?:string[]}[]} */
export const RULES = [
  {
    id: 'auth_401', match: /\b401\b|unauthorized|invalid api key|incorrect api key|invalid_api_key|authenticationerror/i,
    title: fix('Ключ не принят (401)', 'Key rejected (401)'),
    why: fix('Сервис видел запрос, но не узнаёт ключ: опечатка, истёкший/отозванный ключ, ключ из другой организации/проекта.', 'The service saw the request but does not recognise the key: typo, revoked key, or a key from another org/project.'),
    do: [
      fix('Пересоздай ключ: раздел API keys на сайте разработчика → «Create/Revoke».', 'Re-create the key in the API-keys section.'),
      fix('Проверь, что в переменной нет кавычек, пробелов и слова «Bearer » внутри значения.', 'Make sure the env value has no quotes, spaces or a literal "Bearer " prefix.'),
      fix('У OpenAI ключ вида sk-proj-… привязан к проекту; у Anthropic — sk-ant-… из console, а не из claude.ai.', 'OpenAI sk-proj-… keys are project-bound; Anthropic keys come from console, not claude.ai.'),
    ],
  },
  {
    id: 'forbidden_403', match: /\b403\b|forbidden|permission denied|does not have permissions|access denied/i,
    title: fix('Доступ запрещён (403)', 'Forbidden (403)'),
    why: fix('Ключ валидный, но прав не хватает: не выбрана организация/подписка, модель платная, у Azure ключ не от этого ресурса.', 'Key is valid but lacks rights: wrong org/subscription, paid model, or an Azure key from another resource.'),
    do: [
      fix('Проверь организацию/проект в шапке сайта и создай ключ заново в нужном месте.', 'Check the org/project in the site header and re-create the key there.'),
      fix('Azure: model = имя **деплоя**, а не имя модели из каталога; ключ — со страницы Keys and Endpoint.', 'Azure: pass the deployment name, and take the key from Keys and Endpoint.'),
      fix('GitHub Models: у fine-grained токена должно быть включено разрешение GitHub Models.', 'GitHub Models: the fine-grained token needs the GitHub Models permission.'),
    ],
    provider: ['azure-openai', 'github-models', 'openai'],
  },
  {
    id: 'billing_402', match: /\b402\b|insufficient (balance|quota)|payment required|billing|out of credit|exceeded your current quota/i,
    title: fix('Деньги/квота (402, insufficient_quota)', 'Billing or quota (402, insufficient_quota)'),
    why: fix('Лимиты или баланс: оплата не добавлена, квота_free исчерпана, или расход упёрся в суточный лимит.', 'Payment missing, free quota exhausted, or a daily spend cap hit.'),
    do: [
      fix('Зайди в Billing/Usage на сайте разработчика: там видно, исчерпан ли баланс или включён лимит.', 'Open Billing/Usage on the vendor site — it shows balance vs limits.'),
      fix('Подними мягкий вариант: поставь secondary-контур на локальную модель (ollama) и кэш.', 'Cheap fallback: point the secondary mind at a local model (ollama) and keep the cache on.'),
      fix('В faircraft уже стоят backoff + breaker: агент не долбит сервис, а ждёт и молчит в чат.', 'faircraft already retries with backoff + breaker and never spams chat.'),
    ],
  },
  {
    id: 'rate_429', match: /\b429\b|rate ?limit|too many requests|tokens per (minute|day)|requests per minute/i,
    title: fix('Слишком часто (429)', 'Rate limited (429)'),
    why: fix('Превышен темп запросов/токенов. У бесплатных тарифов это нормально на длинной цели.', 'Requests/token rate exceeded — normal on free tiers for long goals.'),
    do: [
      fix('Уменьшай длину истории и включи компактный промпт: у agent есть сжатие и кэш LRU.', 'Shorten history and keep the compact prompt: cache + LRU are built in.'),
      fix('Вторичный ИИ при 429 подхватывает цель сам (offlinePolicy: secondary).', 'The secondary mind takes over while the main brain is throttled.'),
      fix('Подними лимит на сайте (Usage limits / Tier) либо возьми модель быстрее и дешевле (groq, cerebras).', 'Raise limits on the site or switch to a faster cheaper vendor (groq, cerebras).'),
    ],
    provider: ['groq', 'cerebras', 'sambanova', 'google'],
  },
  {
    id: 'model_not_found', match: /model[_ -]?not[_ -]?found|does not exist|invalid model|unknown model|\b404\b.*model|no endpoints found|the model .* is not available/i,
    title: fix('Нет такой модели (404 / model_not_found)', 'No such model (404 / model_not_found)'),
    why: fix('Id модели скопирован из блога, а не из /models; у некоторых сервисов id с регистром и суффиксами.', 'The model id came from a blog post instead of /models; ids are case- and suffix-sensitive.'),
    do: [
      fix('Выполни `node src/cli.js --doctor <provider>` — он спросит /models и покажет настоящие имена.', 'Run `node src/cli.js --doctor <provider>` to list real ids from /models.'),
      fix('Или руками: curl -s $LLM_BASE_URL/models -H "authorization: Bearer $LLM_API_KEY".', 'Or manually: curl -s $LLM_BASE_URL/models -H "authorization: Bearer $LLM_API_KEY".'),
      fix('Together/Fireworks: id вида org/Model-Casing и accounts/fireworks/models/…', 'Together/Fireworks: use org/Model-Casing and accounts/fireworks/models/… ids.'),
    ],
  },
  {
    id: 'conn_refused', match: /ECONNREFUSED|connection refused|ECONNRESET|EHOSTUNREACH|could not connect/i,
    title: fix('Сервер не слушает (ECONNREFUSED)', 'Nothing listening (ECONNREFUSED)'),
    why: fix('Локальный сервер не запущен или порт другой: LM Studio не нажал Start, Ollama не поднят, llama-server не в той папке.', 'The local server is not running or the port differs: LM Studio server not started, Ollama down, wrong port.'),
    do: [
      fix('Ollama: `ollama serve` обычно стартует сам; проверь `curl -s localhost:11434/v1/models`.', 'Ollama: `ollama serve` usually autostarts; check `curl -s localhost:11434/v1/models`.'),
      fix('LM Studio: вкладка Developer → Local Server → **Start** (порт 1234).', 'LM Studio: Developer → Local Server → **Start** (port 1234).'),
      fix('llama.cpp: `llama-server -m model.gguf --port 8080`, baseUrl = http://127.0.0.1:8080/v1.', 'llama.cpp: run llama-server and use http://127.0.0.1:8080/v1.'),
      fix('baseUrl обязан заканчиваться на /v1, а не /api (частая ошибка с Ollama).', 'baseUrl must end with /v1, not /api (classic Ollama mistake).'),
    ],
    provider: ['ollama', 'lmstudio', 'llamacpp', 'vllm', 'koboldcpp'],
  },
  {
    id: 'dns', match: /ENOTFOUND|EAI_AGAIN|getaddrinfo|no such host|name or service not known/i,
    title: fix('Домен не резолвится (ENOTFOUND)', 'DNS failure (ENOTFOUND)'),
    why: fix('Опечатка в baseUrl, нет сети/VPN, или блокировщик режет домен провайдера.', 'Typo in baseUrl, no network/VPN, or a blocker cutting the vendor domain.'),
    do: [
      fix('Сверь baseUrl со страницей «Endpoints» на сайте разработчика (--where <provider>).', 'Compare baseUrl with the vendor “Endpoints” page (--where <provider>).'),
      fix('Проверь `node src/cli.js --doctor <provider>` — он отдельно покажет DNS, TCP и HTTP.', '`--doctor` reports DNS, TCP and HTTP separately.'),
    ],
  },
  {
    id: 'tls', match: /self[- ]signed|unable to verify|CERT_|ERR_TLS|ssl|handshake/i,
    title: fix('Сертификат (TLS)', 'TLS certificate problem'),
    why: fix('Корпоративный прокси/антивирус подменяет сертификат, либо у self-hosted сервера он самоподписанный.', 'A corporate proxy/AV swaps the certificate, or a self-hosted server uses a self-signed one.'),
    do: [
      fix('Для self-hosted: поставь NODE_EXTRA_CA_CERTS=ca.pem или запускай по http:// на 127.0.0.1.', 'Self-hosted: set NODE_EXTRA_CA_CERTS=ca.pem or serve http:// on 127.0.0.1.'),
      fix('Для прокси: добавь корневой сертификат прокси в доверенные (не отключай проверку).', 'Corporate proxy: trust the proxy root CA instead of disabling verification.'),
    ],
  },
  {
    id: 'timeout', match: /timed? ?out|ETIMEDOUT|AbortError|abort|deadline exceeded/i,
    title: fix('Таймаут', 'Timeout'),
    why: fix('Модель думает дольше таймаута: длинный промпт, CPU-инференс, очередь провайдера.', 'The model takes longer than the timeout: long prompt, CPU inference, or provider queue.'),
    do: [
      fix('Увеличь `timeoutMs` в createStack({ transport }) или поставь стриминг (stream: true).', 'Raise timeoutMs or enable streaming (stream: true).'),
      fix('Для локальных моделей на CPU бери 7B-Q4 и снижай max_tokens; скорость видно в report().brain.speed.', 'For CPU inference use 7B-Q4, lower max_tokens; report().brain.speed shows tok/s.'),
    ],
  },
  {
    id: 'html_instead_of_json', match: /unexpected token\s*<|<!doctype\s*html|<html[\s>]|<head>|<title>/i,
    title: fix('HTML вместо JSON', 'HTML instead of JSON'),
    why: fix('baseUrl указывает на веб-страницу (или на captive portal), а не на API: вместо ответа пришла страница «404» или логин.', 'baseUrl points to a web page (or captive portal) instead of the API endpoint.'),
    do: [
      fix('В baseUrl должен быть путь вида /v1 (пример: https://api.groq.com/openai/v1).', 'baseUrl must be a path like /v1 (e.g. https://api.groq.com/openai/v1).'),
      fix('Проверь: `curl -i <base>/models` — если в ответе <!DOCTYPE html>, адрес не API.', 'Check `curl -i <base>/models`: an HTML body means it is not the API URL.'),
    ],
  },
  {
    id: 'cors', match: /cors|cross-origin|blocked by origin|preflight/i,
    title: fix('CORS (браузер/Electron)', 'CORS (browser/Electron)'),
    why: fix('Запрос из браузера на API-провайдера: у провайдера нет Access-Control-Allow-Origin для твоего origin.', 'A browser/Electron call straight to the vendor: no Access-Control-Allow-Origin for your origin.'),
    do: [
      fix('В UI faircraft запросы идут через main-процесс (IPC) или через локальный мост `npm run ui`, а не из окна.', 'faircraft UI calls the vendor from the main process (IPC) or via the local bridge (`npm run ui`), never from the window.'),
      fix('Для своего сервера добавь CORS-заголовки; прокси-обёртка — тот же мост.', 'For your own server add CORS headers, or put the bridge in front.'),
    ],
  },
  {
    id: 'empty_response', match: /empty (completion|response)|no content|content filter|finish_reason: ?content_filter|safety/i,
    title: fix('Пустой ответ / филtrer безопасности', 'Empty answer / safety filter'),
    why: fix('Модель отдала пустоту: сработал content filter, или ответ «съели» max_tokens/плохой парсинг.', 'The model returned nothing: content filter, max_tokens too small, or bad parsing.'),
    do: [
      fix('Подними max_tokens и убери из промпта слова-триггеры фильтров (у faircraft они и так не нужны).', 'Raise max_tokens; remove filter-triggering words.'),
      fix('faircraft при пустоте делает 1 автоповтор с компактным промптом, а потом отдаёт цель вторичному ИИ.', 'faircraft retries once, then hands the goal to the secondary mind.'),
    ],
  },
  {
    id: 'context_length', match: /context length|maximum context|too many tokens|reduce the length|prompt is too long|input length and .* exceed/i,
    title: fix('Слишком длинный контекст', 'Context too long'),
    why: fix('История + наблюдение + туториалы перевесили окно модели.', 'History + observation + tutorials exceeded the context window.'),
    do: [
      fix('Уменьши историю (`--history N`) или включи компактный режим команд (`toolsVerbose: false`).', 'Shrink history or keep the compact command list.'),
      fix('Смотри report().brain.cache — кэш и prompt-caching держат стабильную часть промпта.', 'report().brain.cache shows how prompt-caching keeps the stable part.'),
    ],
  },
  {
    id: 'server_5xx', match: /\b50[0-4]\b|internal server error|bad gateway|service unavailable|overloaded/i,
    title: fix('Сервис лежит (5xx)', 'Service down (5xx)'),
    why: fix('Провайдер перегружен или падает: это не твоя конфигурация.', 'The vendor is overloaded or failing — not your config.'),
    do: [
      fix('Статус-страница разработчика: ищи «Status»/«System status» в футере сайта.', 'Look for “Status”/“System status” in the vendor site footer.'),
      fix('faircraft в этот момент включает вторичный ИИ и доделывает цель без мозга; чат молчит.', 'faircraft switches to the secondary mind and finishes the goal silently.'),
    ],
  },
  {
    id: 'no_key', match: /no api key|api key.*(missing|required)|LLM_API_KEY|set the (env|environment)/i,
    title: fix('Ключ не задан', 'Key not set'),
    why: fix('Переменная окружения пустая (или задана в другом шелле/терминале).', 'The env var is empty or set in a different shell.'),
    do: [
      fix('Экспортируй в том же терминале: export LLM_API_KEY=sk-… (Windows: set / $env:).', 'Export in the same shell: export LLM_API_KEY=sk-… (Windows: $env:).'),
      fix('Проверка: `node src/cli.js --doctor openai` скажет, видит ли faircraft ключ и куда шлёт.', '`--doctor openai` reports whether faircraft sees the key and where it sends.'),
    ],
  },
  {
    id: 'stream_broken', match: /eventsource|sse|text\/event-stream|stream.*abort|chunk/i,
    title: fix('Стриминг оборвался', 'Stream interrupted'),
    why: fix('Промежуточный прокси буферизует SSE или режет соединение.', 'A proxy is buffering SSE or cutting the connection.'),
    do: [
      fix('Для теста выключи стриминг: `createStack({ stream: false })` или `--no-stream` в CLI.', 'Disable streaming for a test: `stream:false` / `--no-stream`.'),
      fix('Выполни `curl -N <base>/chat/completions` с "stream": true — видно, кто обрывает.', 'Run curl -N with "stream": true to see who cuts it.'),
    ],
  },
  {
    id: 'site_broken', match: /empty html|spa|render|javascript|не читается|кривой сайт|0 байт|не извлечь/i,
    title: fix('Сайт разработчика не читается', 'Vendor site is unreadable'),
    why: fix('SPA без SSR, 404 на нужном разделе, или страница целиком на JS — текст извлечь нельзя.', 'SPA without SSR, a 404 section, or a fully JS-rendered page.'),
    do: [
      fix('faircraft сам переключится на встроенную справку: `node src/cli.js --where <provider>`.', 'faircraft falls back to the built-in guide: `--where <provider>`.'),
      fix('Лёгкий хелп по кривому сайту: `node src/cli.js --site <url> --query "api key"` — он достаёт текст из скриптов, угадывает кодировку и режет мусор.', 'Light help for a broken site: `--site <url> --query "api key"` pulls text out of JS bundles, guesses the charset, drops noise.'),
      fix('Крайний способ — спроси сам API: `GET <base>/models`; список ключей часто виден в `/settings`.', 'Last resort: ask the API — `GET <base>/models`; key pages usually live under /settings.'),
    ],
  },
];

/** @param {{lang?:'ru'|'en', max?:number}} opts */
export function triage(message, { lang = 'ru', max = 3 } = {}) {
  const text = String(message ?? '');
  if (!text.trim()) return { ok: false, matches: [], hint: 'пришли текст ошибки или `--triage "…"`' };
  const matches = RULES
    .filter((r) => r.match.test(text))
    .map((r) => ({
      id: r.id,
      title: r.title[lang] ?? r.title.ru,
      why: r.why[lang] ?? r.why.ru,
      do: (r.do ?? []).map((d) => d[lang] ?? d.ru),
      provider: r.provider ?? [],
    }));
  if (!matches.length) {
    return {
      ok: false, matches: [], text: text.slice(0, 200),
      hint: lang === 'ru'
        ? 'похоже на нестандартный случай: сходи `--where <провайдер>` и сверь baseUrl/ключ; если сеть есть — `--site <страница разработчика>`'
        : 'unusual case: run `--where <provider>` and compare baseUrl/key; with network access try `--site <vendor page>`',
    };
  }
  return { ok: true, matches: matches.slice(0, max), total: matches.length };
}

export const TRIAGE_IDS = RULES.map((r) => r.id);
