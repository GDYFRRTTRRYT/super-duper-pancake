/**
 * Реестр сервисов модели: как создать конфигурацию и **где именно на сайте разработчика**
 * взять ключ/base URL. Данные собраны в одном месте — их используют: CLI (--providers,
 * --where, --config-show, --doctor), вкладка «Помощь» в UI, docs/HELP.md и офлайн-фолбэк,
 * когда сайт разработчика недоступен или сверстан так, что читается плохо.
 *
 * Поля:
 *  id, name, kind ('cloud'|'local'|'proxy'|'enterprise'), site (главная), keyPage (где ключ),
 *  path (пунктиром по интерфейсу сайта), steps {ru[], en[]} (что нажать), baseUrl, keyEnv,
 *  auth ('bearer'|'header'|'none'), compatible (OpenAI-совместимый /chat/completions),
 *  modelList ('/models'|null), models[] (примеры id), docs, pitfalls[] (что обычно ломается),
 *  verify (как проверить без агента), pricing (что сказать пользователю про деньги),
 *  offline (true — ключ не нужен вообще, модель своя).
 */

/**
 * нормализатор провайдера: дописывает то, что должно быть у ВСЕХ (подсказки «что ломается»
 * и синонимы для поиска), чтобы карточка никогда не была пустой
 */
const SYNONYMS = {
  openai: ['gpt', 'gpt-4o', 'gpt-4.1', 'chatgpt', 'plus', 'apikey', 'ключ апи'],
  anthropic: ['claude', 'claude-3', 'claude sonnet', 'антропик', 'консоль'],
  google: ['gemini', 'ai studio', 'aistudio', 'гугл', 'бесплатно', 'free'],
  groq: ['быстро', 'fast', 'lpu', 'бесплатный тариф', 'llama'],
  mistral: ['le chat', 'мистрал', 'pixtral', 'mistral-large'],
  deepseek: ['дипсист', 'reasoner', 'дешёво', 'cheap', 'v3'],
  openrouter: ['прокси', 'proxy', 'много моделей', 'aggregator', 'модели сразу'],
  together: ['together.ai', 'open source моделей', 'агрегатор'],
  fireworks: ['fire-attention', 'быстро', 'fast'],
  cerebras: ['самый быстрый', '1500 tok', 'быстро', 'вторичный интеллект'],
  xai: ['grok', 'икс', 'twitter'],
  sambanova: ['быстро', 'fast', 'baichuan'],
  huggingface: ['hf', 'инференс', 'serverless', 'модели хаб'],
  'github-models': ['github', 'copilot', 'models', 'бесплатно', 'fine-grained'],
  'azure-openai': ['azure', 'microsoft', 'enterprise', 'деплоймент', 'deployment', 'entra'],
  ollama: ['локально', 'без интернета', 'offline', 'свой', 'gguf', 'localhost', '11434', 'без ключа'],
  lmstudio: ['локально', 'gui', 'без интернета', 'offline', 'gguf', '1234', 'без ключа', 'приложение'],
  llamacpp: ['локально', 'без интернета', 'offline', 'gguf', 'llama.cpp', '8080', 'без ключа', 'cpu'],
  vllm: ['локально', 'offline', 'gpu', '8000', 'сервер моделей', 'без ключа'],
  koboldcpp: ['локально', 'offline', 'rpg', '5001', 'без ключа', 'клон'],
  custom: ['свой', 'own', 'local server', 'self-hosted', 'openai-совместимый', 'v1'],
};

const TAGS = {
  local: ['локально', 'локальный', 'без интернета', 'оффлайн', 'offline', 'own machine', 'свой сервер', 'без ключа', 'бесплатно локально'],
  cloud: ['облако', 'облачный', 'клауд', 'cloud', 'api ключ', 'нужен ключ', 'зарубежный', 'по подписке'],
  proxy: ['прокси', 'агрегатор', 'много моделей', 'один ключ много', 'switch models'],
  enterprise: ['enterprise', 'azure', 'корпоративный', 'sso', 'tenant'],
};

const GENERIC_PITFALLS = {
  cloud: [
    'Ключ создан в другой организации/проекте — запрос уходит не туда и получает 401.',
    'Баланс/квота исчерпана: 429 или 402, а не «плохой ключ».',
    'В baseUrl нет пути версии (/v1) — приходит HTML-страница вместо JSON.',
  ],
  local: [
    'Сервер не запущен → ECONNREFUSED; это не проблема клиента.',
    'Порт не тот (11434/1234/8080/5001) или вместо /v1 подставлен /api.',
    'Модель есть в списке, но не скачана → 404 file manifest.',
  ],
  proxy: [
    'Модель в каталоге прокси называется с префиксом провайдера (openai/gpt-4o-mini) — передавай id целиком.',
    '429 у прокси часто означает квоту конкретного upstream, а не твоего баланса.',
    'Нужен отдельный ключ прокси, а не ключ целевого сервиса.',
  ],
  enterprise: [
    'deployment name ≠ имя модели: в конфиге нужен именно деплоймент.',
    'Ключ и endpoint относятся к ресурсу; второй ресурс — другой ключ.',
    ' Entra/SSO-доступ живёт 24 часа — потом 401 без смены ключа.',
  ],
};

function p(o) {
  const syn = SYNONYMS[o.id] ?? [];
  const tags = TAGS[o.kind] ?? [];
  return {
    ...o,
    pitfalls: [...new Set([...(o.pitfalls ?? []), ...(GENERIC_PITFALLS[o.kind] ?? [])].filter(Boolean))],
    pathEn: localizePath(o.path ?? '', 'en'),
    synonyms: [...new Set([...syn, ...tags, ...(o.tags ?? [])])],
    tags: [...new Set([...tags, ...(o.tags ?? [])])],
  };
}

/** crumbs-пути на сайтах: русские вставки → нейтральная англоязычная формулировка */
const PATH_PHRASES = [
  ['(выбрать организацию)', '(select organization)'],
  ['Google-аккаунт', 'Google account'],
  ['в проекте', 'in your project'],
  ['(в меню слева)', '(left menu)'],
  ['в меню слева', 'left menu'],
  ['тип:', 'type:'],
  ['скопировать', 'then copy it'],
  ['в конфиге ключ не заполнять', 'no key in the config'],
  ['приложение LM Studio', 'the LM Studio app'],
  ['вкладка', 'tab:'],
  ['запуск:', 'start it with:'],
  ['OpenAI-эндпоинты на', 'OpenAI endpoints at'],
  ['OpenAI-сервер на', 'OpenAI server at'],
  ['порт', 'port'],
  ['общий алгоритм поиска:', 'general search pattern:'],
  ['выбранный ресурс', 'the selected resource'],
  ['из раздела', 'from the section'],
  ['раздела', 'section'],
  ['раздел', 'section'],
  ['勾选 Models', 'tick "Models"'],
];

/** @param {{path?:string,pathEn?:string}} prov @param {string} lang */
export function pathFor(prov, lang = 'ru') {
  if (!prov) return '';
  return lang === 'ru' ? (prov.path ?? '') : (prov.pathEn ?? localizePath(prov.path ?? '', 'en'));
}

/** @param {string} path @param {string} lang */
export function localizePath(path, lang = 'ru') {
  if (lang === 'ru' || !path) return path;
  let out = String(path);
  for (const [from, to] of PATH_PHRASES) out = out.split(from).join(to);
  return out;
}

export const PROVIDERS = [
  p({
    id: 'openai', name: 'OpenAI', kind: 'cloud', site: 'https://platform.openai.com',
    keyPage: 'https://platform.openai.com/api-keys',
    path: 'platform.openai.com → Log in → (выбрать организацию) → API keys → "+ Create new secret key"',
    baseUrl: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY', auth: 'bearer', compatible: true,
    modelList: '/models', docs: 'https://platform.openai.com/docs/api-reference',
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'o4-mini'],
    steps: {
      ru: [
        'Открой platform.openai.com и войди по e-mail/Google.',
        'Слева вверху убедись, что выбрана нужная организация (Org) — ключи привязаны к ней.',
        'Раздел «API keys» → «+ Create new secret key» → Name (например faircraft) → «Secret key».',
        'Скопируй ключ ОДИН раз: закрытое окно не покажет его снова, только «Regenerate».',
        'Проверь баланс/лимит: «Billing» → «Usage» — без добавленного способа оплаты ключ вернёт 401/403.',
      ],
      en: [
        'Open platform.openai.com and log in.',
        'Pick the right organization in the top-left (keys are per-org).',
        'Go to “API keys” → “+ Create new secret key” → name it → reveal “Secret key”.',
        'Copy it once: the console never shows it again (only “Regenerate”).',
        'Check “Billing” → “Usage”: without a payment method the key answers 401/403.',
      ],
    },
    pitfalls: [
      'sk-proj-… (project key) работает только с тем проектом, в котором создан.',
      '429 insufficient_quota = не кончился лимит, а не добавлена оплата.',
      'Модель вида «gpt-5» может называться иначе в /models — сверяй список, а не блог.',
    ],
    verify: 'curl -s $OPENAI_BASE_URL/models -H "authorization: Bearer $OPENAI_API_KEY" | head -c 300',
    pricing: 'плата за токены; для агента дешевле всего mini-модели, кэш LRU + prompt-caching уменьшают счёт',
  }),
  p({
    id: 'anthropic', name: 'Anthropic (Claude)', kind: 'cloud', site: 'https://console.anthropic.com',
    keyPage: 'https://console.anthropic.com/settings/keys',
    path: 'console.anthropic.com → Sign in → Settings → API Keys → “Add key”',
    baseUrl: 'https://api.anthropic.com/v1', keyEnv: 'ANTHROPIC_API_KEY', auth: 'x-api-key', compatible: false,
    modelList: '/models', docs: 'https://docs.anthropic.com/en/api/getting-started',
    models: ['claude-sonnet-4-5', 'claude-haiku-4-5'],
    steps: {
      ru: [
        'console.anthropic.com → Sign in (отдельный аккаунт, не claude.ai!).',
        'Settings → API Keys → «Add key» → скопируй sk-ant-…',
        'Работает только с REST `/v1/messages` (не `/chat/completions`), заголовок `x-api-key` + `anthropic-version`.',
        'Кредиты: Billing → Add credit; у новых аккаунтов лимит маленьких — начни с haiku.',
      ],
      en: [
        'console.anthropic.com → Sign in (separate account from claude.ai!).',
        'Settings → API Keys → “Add key”, copy the sk-ant-… value.',
        'It serves REST `/v1/messages` (not `/chat/completions`); needs `x-api-key` + `anthropic-version` headers.',
        'Billing → Add credit; fresh accounts have small limits, start with haiku.',
      ],
    },
    pitfalls: [
      'Ключ claude.ai (подписка) НЕ等于 API-ключ: консоль требует отдельный billing.',
      '401 + "x-api-key header missing" — забыт anthropic-version, а не ключ.',
      'Нужен отдельный адаптер: у нас его делает `transport: anthropicTransport(...)`.',
    ],
    verify: 'curl -s https://api.anthropic.com/v1/messages -H "x-api-key: $ANTHROPIC_API_KEY" -H "anthropic-version: 2023-06-01" -H "content-type: application/json" -d \'{"model":"claude-haiku-4-5","max_tokens":16,"messages":[{"role":"user","content":"ping"}]}\'',
    pricing: 'дороже openai-mini на длинном контексте; стриминг + сжатый промпт обязательны',
  }),
  p({
    id: 'google', name: 'Google AI Studio (Gemini)', kind: 'cloud', site: 'https://aistudio.google.com',
    keyPage: 'https://aistudio.google.com/apikey',
    path: 'aistudio.google.com → Get API key (Google-аккаунт) → “Create API key” в проекте',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyEnv: 'GEMINI_API_KEY', auth: 'bearer', compatible: true,
    modelList: '/models', docs: 'https://ai.google.dev/gemini-api/docs/openai',
    models: ['gemini-2.5-flash', 'gemini-2.0-flash'],
    steps: {
      ru: [
        'aistudio.google.com → войди Google-аккаунтом → «Get API key».',
        '«Create API key» → выбираешь/создаёшь проект Cloud (без проекта ключ не создастся).',
        'Свободный тариф есть, но rate limit маленький: для агента включай кэш и backoff.',
        'OpenAI-совместимый endpoint — `/v1beta/openai`, поэтому faircraft работает без своего адаптера.',
      ],
      en: [
        'aistudio.google.com → sign in → “Get API key”.',
        '“Create API key” → pick/create a Cloud project (a key cannot exist without one).',
        'Free tier exists but has a low rate limit — keep cache + backoff on for an agent.',
        'The OpenAI-compatible endpoint is `/v1beta/openai`, so faircraft needs no custom adapter.',
      ],
    },
    pitfalls: [
      'Ключ из Vertex AI ≠ ключ из AI Studio: разные baseUrl и разная авторизация.',
      '403 PERMISSION_DENIED «Cloud Billing not enabled» = не выбран биллинг-аккаунт проекта.',
    ],
    verify: 'curl -s "$GEMINI_BASE_URL/models?key=$GEMINI_API_KEY" | head -c 300',
    pricing: 'у flash есть бесплатные квоты — дешевле всего для вторичного ИИ',
  }),
  p({
    id: 'groq', name: 'Groq (LPU, очень быстро)', kind: 'cloud', site: 'https://console.groq.com',
    keyPage: 'https://console.groq.com/keys',
    path: 'console.groq.com → Sign in (GitHub/Google) → API Keys → “Create API Key”',
    baseUrl: 'https://api.groq.com/openai/v1', keyEnv: 'GROQ_API_KEY', auth: 'bearer', compatible: true,
    modelList: '/models', docs: 'https://console.groq.com/docs',
    models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'],
    steps: {
      ru: [
        'console.groq.com → Sign in через GitHub или Google.',
        'Меню слева → «API Keys» → «Create API Key» → скопируй gsk_…',
        'Идеально для озвучки «дум вслух»: 300–800 токенов/с, агент не висит между командами.',
        'Имя модели бери из «Model documentation» — у Groq они с суффиксом -versatile/-fast.',
      ],
      en: [
        'console.groq.com → sign in with GitHub or Google.',
        'Left menu → “API Keys” → “Create API Key”, copy the gsk_… value.',
        'Great for thinking-out-loud: 300–800 tok/s, no stall between commands.',
        'Take the model id from “Model documentation” — Groq ids end with -versatile/-fast.',
      ],
    },
    pitfalls: [
      '429 «rate limit exceeded» на бесплатном тарифе приходит пачками — держи secondary-контур и кэш.',
      '1M контекста нет: режь историю (у нас это делает guard/компакция).',
    ],
    verify: 'curl -s https://api.groq.com/openai/v1/models -H "authorization: Bearer $GROQ_API_KEY" | head -c 300',
    pricing: 'бесплатный tier + очень дешёвый paid',
  }),
  p({
    id: 'mistral', name: 'Mistral La Plateforme', kind: 'cloud', site: 'https://console.mistral.ai',
    keyPage: 'https://console.mistral.ai/user/api-keys',
    path: 'console.mistral.ai → Log in → «API keys» (в меню слева) → «Create new key»',
    baseUrl: 'https://api.mistral.ai/v1', keyEnv: 'MISTRAL_API_KEY', auth: 'bearer', compatible: true,
    modelList: '/v1/models', docs: 'https://docs.mistral.ai/getting-started/quick_start/',
    models: ['mistral-small-latest', 'open-mistral-nemo', 'magistral-small'],
    steps: {
      ru: [
        'console.mistral.ai → войди (Discord/Google/email).',
        'Слева «API keys» → «Create new key» → задай имя и права → скопируй ключ.',
        'Первый ключ требует верификации e-mail и иногда — лимита «Free tier» в настройках организации.',
        'Endpoint `/v1`, OpenAI-совместимый; для reason-моделей нужен `thinking` в payload.',
      ],
      en: [
        'console.mistral.ai → log in (Discord/Google/email).',
        'Left menu “API keys” → “Create new key”, set name + grants, copy it.',
        'The first key needs e-mail verification; free-tier limits live in organization settings.',
        'Endpoint is `/v1` and OpenAI-compatible; reasoning models need `thinking` in the payload.',
      ],
    },
    pitfalls: ['402 Payment Required у бесплатного ключа на платных моделях — бери small/nemo.'],
    verify: 'curl -s https://api.mistral.ai/v1/models -H "authorization: Bearer $MISTRAL_API_KEY" | head -c 200',
    pricing: 'дешёвые строчки small/nemo',
  }),
  p({
    id: 'deepseek', name: 'DeepSeek', kind: 'cloud', site: 'https://platform.deepseek.com',
    keyPage: 'https://platform.deepseek.com/api_keys',
    path: 'platform.deepseek.com → Sign up (телефон/почта) → API Keys → “Create API Key”',
    baseUrl: 'https://api.deepseek.com/v1', keyEnv: 'DEEPSEEK_API_KEY', auth: 'bearer', compatible: true,
    modelList: '/models', docs: 'https://api-docs.deepseek.com',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    steps: {
      ru: [
        'platform.deepseek.com → Sign up (нужен телефон для SMS) → пополни баланс (Top up).',
        'API Keys → “Create API Key” → скопируй sk-…',
        'deepseek-reasoner даёт «длинные размышления» — хорошо для вторичного ИИ, но медленнее.',
      ],
      en: [
        'platform.deepseek.com → sign up (phone verification) → top up the balance.',
        'API Keys → “Create API Key”, copy the sk-… value.',
        'deepseek-reasoner gives long thinking traces — good for the secondary mind, but slower.',
      ],
    },
    pitfalls: ['Без баланса — 402 Insufficient Balance, а не 401.', 'Сайт иногда отдаёт пустой HTML без JS: используй /models.'],
    verify: 'curl -s https://api.deepseek.com/models -H "authorization: Bearer $DEEPSEEK_API_KEY"',
    pricing: 'очень дёшево',
  }),
  p({
    id: 'openrouter', name: 'OpenRouter (агрегатор 300+ моделей)', kind: 'proxy', site: 'https://openrouter.ai',
    keyPage: 'https://openrouter.ai/settings/keys',
    path: 'openrouter.ai → Sign in → Settings → Activity & keys → “Create Key”',
    baseUrl: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY', auth: 'bearer', compatible: true,
    modelList: '/models', docs: 'https://openrouter.ai/docs/quickstart',
    models: ['anthropic/claude-sonnet-4.5', 'openai/gpt-4o-mini', 'meta-llama/llama-3.3-70b-instruct'],
    steps: {
      ru: [
        'openrouter.ai → Sign in (GitHub лучше всего) → Settings → «Activity & keys» → “Create Key”.',
        'Каталог моделей: openrouter.ai/models → жми на модель → копируй id вида `vendor/model`.',
        'В настройках ключа поставь лимит кредитов — иначе один кривой цикл сожжет баланс за ночь.',
        'Можно указать `:free`-модели для отладки: id вида `meta-llama/llama-3.3-70b-instruct:free`.',
      ],
      en: [
        'openrouter.ai → sign in → Settings → “Activity & keys” → “Create Key”.',
        'Catalog: openrouter.ai/models → click a model → copy the `vendor/model` id.',
        'Set a credit limit on the key, otherwise one bad loop burns the balance overnight.',
        '`:free` variants exist for debugging (`…:free`).',
      ],
    },
    pitfalls: ['429 + «No endpoints found» = id модели написан вручную, а не скопирован из каталога.'],
    verify: 'curl -s https://openrouter.ai/api/v1/models -H "authorization: Bearer $OPENROUTER_API_KEY" | head -c 300',
    pricing: 'как у исходного вендора + иногда free-варианты',
  }),
  p({
    id: 'together', name: 'Together AI', kind: 'cloud', site: 'https://api.together.xyz',
    keyPage: 'https://api.together.xyz/settings/api-keys',
    path: 'api.together.xyz → Sign in → Settings → API Keys → “+ Create New API Key”',
    baseUrl: 'https://api.together.xyz/v1', keyEnv: 'TOGETHER_API_KEY', auth: 'bearer', compatible: true,
    modelList: '/models', docs: 'https://docs.together.ai/docs/openai-api-compatibility',
    models: ['meta-llama/Llama-3.3-70B-Instruct-Turbo', 'deepseek-ai/DeepSeek-R1-Distill-Llama-70B'],
    steps: {
      ru: [
        'api.together.xyz → Sign in → Settings → «API Keys» → создай ключ.',
        'Id модели всегда `org/Model-Name-Casing` — копировать из Model Catalog, регистр важен.',
      ],
      en: [
        'api.together.xyz → sign in → Settings → “API Keys” → create a key.',
        'Model ids are `org/Model-Name-Casing` — copy from the Model Catalog, casing matters.',
      ],
    },
    pitfalls: ['404 model not found чаще всего из-за регистра или суффикса -Turbo.'],
    verify: 'curl -s https://api.together.xyz/v1/models -H "authorization: Bearer $TOGETHER_API_KEY" | head -c 300',
  }),
  p({
    id: 'fireworks', name: 'Fireworks AI', kind: 'cloud', site: 'https://app.fireworks.ai',
    keyPage: 'https://app.fireworks.ai/settings/users/api-keys',
    path: 'app.fireworks.ai → Sign in → Settings → API Keys → “Add API Key”',
    baseUrl: 'https://api.fireworks.ai/inference/v1', keyEnv: 'FIREWORKS_API_KEY', auth: 'bearer', compatible: true,
    modelList: null, docs: 'https://docs.fireworks.ai/api-reference/introduction',
    models: accounts(),
    steps: {
      ru: [
        'app.fireworks.ai → Settings → «API Keys» → «Add API Key» → fw-…',
        'Id модели — это `accounts/fireworks/models/…` (не человекочитаемое имя с лендинга).',
      ],
      en: [
        'app.fireworks.ai → Settings → “API Keys” → “Add API Key”, copy the fw-… value.',
        'Model ids look like `accounts/fireworks/models/…`, not the marketing name.',
      ],
    },
    pitfalls: ['401 если забыл префикс accounts/fireworks/models.'],
    verify: 'curl -s https://app.fireworks.ai/api/v3/organizations/default/users/me/api_keys -H "authorization: Bearer $FIREWORKS_API_KEY"',
  }),
  p({
    id: 'cerebras', name: 'Cerebras Inference', kind: 'cloud', site: 'https://cloud.cerebras.ai',
    keyPage: 'https://cloud.cerebras.ai',
    path: 'cloud.cerebras.ai → Projects → «API Keys» → “Generate API Key”',
    baseUrl: 'https://api.cerebras.ai/v1', keyEnv: 'CEREBRAS_API_KEY', auth: 'bearer', compatible: true,
    modelList: '/models', docs: 'https://inference-docs.cerebras.ai/api-reference/chat-completions',
    models: ['llama-3.1-8b', 'qwen-3-32b'],
    steps: {
      ru: ['cloud.cerebras.ai → Projects → «API Keys» → Generate → скопируй.', 'Скорость ~1500 tok/s: хорош как раз для вторичного ИИ.'],
      en: ['cloud.cerebras.ai → Projects → “API Keys” → Generate.', '~1500 tok/s, ideal for the secondary mind.'],
    },
    verify: 'curl -s https://api.cerebras.ai/v1/models -H "authorization: Bearer $CEREBRAS_API_KEY" | head -c 300',
  }),
  p({
    id: 'xai', name: 'xAI (Grok)', kind: 'cloud', site: 'https://api.x.ai',
    keyPage: 'https://console.x.ai',
    path: 'console.x.ai → Sign in → Team Dashboard → API Keys → “Create API key”',
    baseUrl: 'https://api.x.ai/v1', keyEnv: 'XAI_API_KEY', auth: 'bearer', compatible: true,
    modelList: '/models', docs: 'https://docs.x.ai/docs/quickstart',
    models: ['grok-4-fast', 'grok-code-fast-1'],
    steps: {
      ru: [
        'console.x.ai → войди через GitHub → Team Dashboard → «API Keys» → “Create API key” → скопируй ключ вида xa-…',
        'Добавь кредиты в «Teams & Billing»: без баланса ответы будут 402/403 даже с валидным ключом.',
        'faircraft: `--base https://api.x.ai/v1 --model grok-4-fast`; id моделей — `GET /v1/models`.',
      ],
      en: [
        'console.x.ai → sign in with GitHub → Team Dashboard → “API keys” → Create, copy the xa-… key.',
        'Add credit under “Teams & Billing”: with a zero balance you get 402/403 even with a valid key.',
        'faircraft: `--base https://api.x.ai/v1 --model grok-4-fast`; ids come from `GET /v1/models`.',
      ],
    },
    verify: 'curl -s https://api.x.ai/v1/models -H "authorization: Bearer $XAI_API_KEY" | head -c 200',
  }),
  p({
    id: 'sambanova', name: 'SambaNova', kind: 'cloud', site: 'https://cloud.sambanova.ai',
    keyPage: 'https://cloud.sambanova.ai/apis',
    path: 'cloud.sambanova.ai → Sign in → «APIs» → “Generate API Key”',
    baseUrl: 'https://api.sambanova.ai/v1', keyEnv: 'SAMBANOVA_API_KEY', auth: 'bearer', compatible: true,
    modelList: '/models', docs: 'https://docs.sambanova.ai/cloud/get-started',
    models: ['Meta-Llama-3.1-8B-Instruct', 'DeepSeek-R1-0528'],
    steps: {
      ru: [
        'cloud.sambanova.ai → зарегистрируйся → «APIs» (левое меню) → “Generate” → скопируй ключ — бесплатный tier сразу выдаёт ~25M токенов.',
        'Имя модели — из каталога models.sambanova.ai (например Meta-Llama-3.3-70B-Instruct), не из названия в статье.',
        'faircraft: `--base https://api.sambanova.ai/v1 --model <id>`; список — `GET /v1/models`.',
      ],
      en: [
        'cloud.sambanova.ai → sign up → “APIs” in the left menu → Generate → copy the key; the free tier ships ~25M tokens up front.',
        'Take the model id from models.sambanova.ai (e.g. Meta-Llama-3.3-70B-Instruct), not from a blog post.',
        'faircraft: `--base https://api.sambanova.ai/v1 --model <id>`; list them with `GET /v1/models`.',
      ],
    },
    verify: 'curl -s https://api.sambanova.ai/v1/models -H "authorization: Bearer $SAMBANOVA_API_KEY" | head -c 300',
  }),
  p({
    id: 'huggingface', name: 'Hugging Face Inference Providers', kind: 'proxy', site: 'https://huggingface.co',
    keyPage: 'https://huggingface.co/settings/tokens',
    path: 'huggingface.co → Settings → Access Tokens → “Create new token” (тип: Inference) → скопировать',
    baseUrl: 'https://router.huggingface.co/v1', keyEnv: 'HF_TOKEN', auth: 'bearer', compatible: true,
    modelList: '/models', docs: 'https://huggingface.co/docs/inference-providers',
    models: ['meta-llama/Llama-3.3-70B-Instruct', 'Qwen/Qwen3-32B'],
    steps: {
      ru: [
        'huggingface.co → Settings → «Access Tokens» → “Create new token”.',
        'Тип роли: «Inference providers» (Fine-grained) — иначе ключ не пустят на router.',
        'Модель указывай полным repo id (`org/name`), провайдера можно не выбирать — router сам.',
      ],
      en: [
        'huggingface.co → Settings → “Access Tokens” → “Create new token”.',
        'Role must include “Inference providers”, otherwise the router rejects it.',
        'Pass the full repo id (`org/name`); the router picks a provider.',
      ],
    },
    pitfalls: ['401 с «read access»-ключом: для инференса нужен отдельный грант.'],
    verify: 'curl -s https://router.huggingface.co/v1/models -H "authorization: Bearer $HF_TOKEN" | head -c 300',
  }),
  p({
    id: 'github-models', name: 'GitHub Models', kind: 'proxy', site: 'https://github.com/marketplace/models',
    keyPage: 'https://github.com/settings/personal-access-tokens',
    path: 'github.com → Settings → Developer settings → Personal access tokens → Fine-grained →勾选 Models (gh-mr) → Generate',
    baseUrl: 'https://models.github.ai/inference', keyEnv: 'GITHUB_TOKEN', auth: 'bearer', compatible: true,
    modelList: '/models', docs: 'https://docs.github.com/en/github-models',
    models: ['openai/gpt-4.1', 'meta/llama-3.3-70b-instruct'],
    steps: {
      ru: [
        'github.com/settings/personal-access-tokens → Fine-grained token.',
        'В «Permissions» найди секцию **GitHub Models** → Models: read/write → Generate token.',
        'Бесплатно в пределах месячной квоты Copilot; id вида `openai/gpt-4.1` — с catalog страницы.',
      ],
      en: [
        'github.com/settings/personal-access-tokens → fine-grained token.',
        'Under “Permissions” find **GitHub Models** → Models: read/write → Generate.',
        'Free within the monthly Copilot quota; ids look like `openai/gpt-4.1`.',
      ],
    },
    pitfalls: ['Классический token с scope `models` тоже подходит, но GitHub помечает его deprecated.'],
    verify: 'curl -s https://models.github.ai/inference/models -H "authorization: Bearer $GITHUB_TOKEN" | head -c 300',
  }),
  p({
    id: 'azure-openai', name: 'Azure OpenAI', kind: 'enterprise', site: 'https://portal.azure.com',
    keyPage: 'https://portal.azure.com/#view/Microsoft_Azure_ProjectOxford/CognitiveServicesHub/~/OpenAI',
    path: 'portal.azure.com → Azure services → «Azure AI Foundry / OpenAI» → выбранный ресурс → Resource Management → **Keys and Endpoint**',
    baseUrl: 'https://<resource>.openai.azure.com/openai/v1', keyEnv: 'AZURE_OPENAI_API_KEY', auth: 'header', compatible: true,
    modelList: null, docs: 'https://learn.microsoft.com/azure/ai-services/openai/',
    models: ['gpt-4o (deployment name)', 'gpt-41-mini (deployment name)'],
    steps: {
      ru: [
        'portal.azure.com → «Azure AI Foundry» → Projects → создай hub (подписка + region).',
        'В hub → «Models» → Deploy → Deployment name (его и передаёшь как model).',
        'Ключ и endpoint: ресурс OpenAI → **Keys and Endpoint** → Key 1 (два ключа, второй на ротацию).',
        'В faircraft: `--base https://<resource>.openai.azure.com/openai/v1 --deployment <имя-деплоя>`.',
      ],
      en: [
        'portal.azure.com → Azure AI Foundry → Projects → create a hub (subscription + region).',
        'In the hub → Models → Deploy → note the **deployment name** (that is what you pass as `model`).',
        'Key + endpoint: the OpenAI resource → **Keys and Endpoint** → Key 1 (Key 2 is for rotation).',
        'faircraft: `--base https://<resource>.openai.azure.com/openai/v1 --deployment <deployment-name>`.',
      ],
    },
    pitfalls: [
      '403 «The customer with identity … does not have permissions on the deployment» = ключ не от этого ресурса/деплоя.',
      'model ≠ имя модели из каталога, а **имя деплоя** — самая частая ошибка.',
      'Разные region дают разные модели: список смотрим в Models → «Deploy new model», а не в доке.',
    ],
    verify: 'curl -s "$AZURE_OPENAI_ENDPOINT/openai/deployments?api-version=2024-02-01" -H "api-key: $AZURE_OPENAI_API_KEY"',
  }),
  p({
    id: 'ollama', name: 'Ollama (локально)', kind: 'local', site: 'https://ollama.com',
    keyPage: 'не нужен — ключа нет',
    path: 'ollama.com/library → `ollama pull <model>` → `curl localhost:11434/api/tags`; в конфиге ключ не заполнять',
    baseUrl: 'http://127.0.0.1:11434/v1', keyEnv: '(нет)', auth: 'none', compatible: true, offline: true,
    modelList: '/models', docs: 'https://github.com/ollama/ollama/blob/main/docs/openai.md',
    models: ['qwen2.5-coder:7b', 'llama3.1:8b', 'deepseek-r1:8b'],
    steps: {
      ru: [
        'ollama.com/download → установи → `ollama pull qwen2.5-coder:7b`.',
        'Сервер поднимается сам на 127.0.0.1:11434; проверка: `ollama list` или `curl localhost:11434/api/tags`.',
        'В faircraft: `--base http://127.0.0.1:11434/v1 --model qwen2.5-coder:7b` (ключ — любой, он не читается).',
        'Ключей нет вообще: если агент жалуется на авторизацию — значит baseUrl уехал на `/api` вместо `/v1`.',
      ],
      en: [
        'ollama.com/download → install → `ollama pull qwen2.5-coder:7b`.',
        'The server listens on 127.0.0.1:11434; check with `ollama list` or `curl localhost:11434/api/tags`.',
        'faircraft: `--base http://127.0.0.1:11434/v1 --model qwen2.5-coder:7b` (the key is ignored).',
        'There are no keys at all: an auth complaint almost always means `/api` instead of `/v1`.',
      ],
    },
    pitfalls: [
      'Модель «есть в списке», но не скачана → 404 file manifest: нужен `ollama pull`.',
      'На CPU маленькая модель деградирует до ~1–5 ток/с: ставь secondary-контур на неё, а основного — на облачную.',
    ],
    verify: 'curl -s http://127.0.0.1:11434/v1/models | head -c 400',
    pricing: 'бесплатно, приватно, без интернета',
  }),
  p({
    id: 'lmstudio', name: 'LM Studio (локально, GUI)', kind: 'local', site: 'https://lmstudio.ai',
    keyPage: 'не нужен',
    path: 'приложение LM Studio → вкладка Developer → Local Server → Model → Start; id модели из My Models',
    baseUrl: 'http://127.0.0.1:1234/v1', keyEnv: '(нет, но можно любой)', auth: 'none', compatible: true, offline: true,
    modelList: '/models', docs: 'https://lmstudio.ai/docs/developer/openai-compat',
    models: ['lmstudio-community/Qwen2.5-7B-Instruct-GGUF', 'user/model-id из интерфейса'],
    steps: {
      ru: [
        'lmstudio.ai → скачай приложение → вкладка «Model Hub» → Download (GGUF, под свою RAM).',
        'Вкладка «Developer» (или «My Models» → Load) → Local Server → **Start Server**.',
        'Порт по умолчанию 1234; в логе сервера написано `http://localhost:1234/v1` — бери оттуда же и model id.',
        'Без запущенного Local Server подключение будет ECONNREFUSED — это не вина faircraft.',
      ],
      en: [
        'lmstudio.ai → download → “Model Hub” tab → Download a GGUF that fits your RAM.',
        '“Developer” tab (or “My Models” → Load) → Local Server → **Start Server**.',
        'Default port 1234; copy the `http://localhost:1234/v1` line and the model id from that same screen.',
        'If the local server is not started you get ECONNREFUSED — not an agent bug.',
      ],
    },
    verify: 'curl -s http://127.0.0.1:1234/v1/models | head -c 400',
  }),
  p({
    id: 'llamacpp', name: 'llama.cpp server', kind: 'local', site: 'https://github.com/ggml-org/llama.cpp',
    keyPage: 'не нужен',
    path: 'запуск: `llama-server -m model.gguf --port 8080` → OpenAI-эндпоинты на `localhost:8080/v1`',
    baseUrl: 'http://127.0.0.1:8080/v1', keyEnv: '(нет; можно --api-key)', auth: 'none', compatible: true, offline: true,
    modelList: '/models', docs: 'https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md',
    models: ['model-id = имя из `--alias`, иначе имя gguf-файла'],
    steps: {
      ru: [
        'Скачай бинарник релиза с github.com/ggml-org/llama.cpp/releases (это же можно в UI faircraft: Help → llama.cpp).',
        '`llama-server -m qwen2.5-coder-7b-instruct-q4_k_m.gguf -c 8192 --port 8080`.',
        'В конфиге: `baseUrl http://127.0.0.1:8080/v1`, `model` — из `curl localhost:8080/v1/models`.',
      ],
      en: [
        'Grab a release binary from github.com/ggml-org/llama.cpp/releases.',
        '`llama-server -m model.gguf -c 8192 --port 8080`.',
        'Config: `baseUrl http://127.0.0.1:8080/v1`; take `model` from `curl localhost:8080/v1/models`.',
      ],
    },
    verify: 'curl -s http://127.0.0.1:8080/v1/models | head -c 400',
  }),
  p({
    id: 'vllm', name: 'vLLM (свой GPU-сервер)', kind: 'local', site: 'https://docs.vllm.ai',
    keyPage: 'не нужен (или свой --api-key)',
    path: '`vllm serve <hf-org/model> --port 8000` → OpenAI-сервер на `localhost:8000/v1`',
    baseUrl: 'http://127.0.0.1:8000/v1', keyEnv: '(опционально)', auth: 'none', compatible: true, offline: true,
    modelList: '/models', docs: 'https://docs.vllm.ai/en/latest/serving/openai_compatible_server.html',
    models: ['то, что указано в `vllm serve …` (hf repo id)'],
    steps: {
      ru: [
        '`pip install vllm` → `vllm serve Qwen/Qwen2.5-Coder-7B-Instruct --api-key token-abc123` (по умолчанию порт 8000).',
        '`curl -s http://127.0.0.1:8000/v1/models` покажет точный id — его и пиши в model.',
        'faircraft: `--base http://127.0.0.1:8000/v1 --model <id> --key token-abc123`; без ключа сервер вернёт 401.',
      ],
      en: [
        '`pip install vllm` → `vllm serve <repo id> --api-key token-abc123` (port 8000 by default).',
        '`curl -s http://127.0.0.1:8000/v1/models` prints the exact served id — copy it into model.',
        'faircraft: `--base http://127.0.0.1:8000/v1 --model <id> --key token-abc123`; without the key the server answers 401.',
      ],
    },
    verify: 'curl -s http://127.0.0.1:8000/v1/models | head -c 400',
  }),
  p({
    id: 'koboldcpp', name: 'KoboldCpp', kind: 'local', site: 'https://github.com/LostRuins/koboldcpp',
    keyPage: 'не нужен',
    path: 'KoboldCpp.exe → GUI → «API: Enable OpenAI-compatible endpoint» → порт 5001',
    baseUrl: 'http://127.0.0.1:5001/v1', keyEnv: '(нет)', auth: 'none', compatible: true, offline: true,
    modelList: '/models', docs: 'https://github.com/LostRuins/koboldcpp/wiki',
    models: ['имя загруженной gguf/safetensors'],
    steps: {
      ru: [
        'Скачай релиз с github.com/LostRuins/koboldcpp/releases (Windows — .exe, Linux — бинарник) → выбери файл gguf/safetensors.',
        'В GUI включи «API: Enable OpenAI-compatible endpoint» и укажи порт (5001 по умолчанию) → Launch.',
        'faircraft: `--base http://127.0.0.1:5001/v1 --model <имя загруженной модели>`; ключ не нужен.',
      ],
      en: [
        'Grab a release from github.com/LostRuins/koboldcpp/releases and load a gguf/safetensors model.',
        'In the GUI enable “API: Enable OpenAI-compatible endpoint”, set the port (5001 by default) → Launch.',
        'faircraft: `--base http://127.0.0.1:5001/v1 --model <loaded model name>`; no key required.',
      ],
    },
    verify: 'curl -s http://127.0.0.1:5001/v1/models | head -c 300',
  }),
  p({
    id: 'custom', name: 'Любой OpenAI-совместимый endpoint', kind: 'cloud', site: '',
    keyPage: 'ищи на сайте разработчика раздел «API keys» / «Tokens» / «Credentials»',
    path: 'общий алгоритм поиска: /settings → /api-keys → header „Authorization: Bearer“ → baseUrl из раздела „Endpoint“',
    baseUrl: '', keyEnv: 'LLM_API_KEY', auth: 'bearer', compatible: true,
    modelList: '/models', docs: '',
    models: [],
    steps: {
      ru: [
        'На сайте разработчика ищи в этом порядке: **API keys** → **Tokens** → **Credentials** → **Access** → **Developer** → **Integrations**.',
        'Левое меню и URL — быстрее всего: попробуй прямые пути `/settings/api-keys`, `/user/settings/api_keys`, `/settings/keys`, `/account/apikeys`.',
        'Endpoint ищи в блоке «Base URL» / «Inference URL» / «OpenAI-compatible»; он должен заканчиваться на `/v1`.',
        'Проверь список моделей: `GET <base>/models` — имена берём только оттуда.',
        'Если сайт — SPA и отдаёт пустой HTML, в faircraft: `node src/cli.js --site <url> --query "api key"` (он вытащит текст даже из кривой вёрстки) или спроси `/models`.',
      ],
      en: [
        'On the vendor site look for, in order: **API keys** → **Tokens** → **Credentials** → **Access** → **Developer** → **Integrations**.',
        'Direct paths beat menus: try `/settings/api-keys`, `/user/settings/api_keys`, `/settings/keys`, `/account/apikeys`.',
        'The endpoint lives in a “Base URL” / “Inference URL” / “OpenAI-compatible” block and must end with `/v1`.',
        'Validate with `GET <base>/models` — take model ids from that list only.',
        'If the site is a SPA serving empty HTML, use `node src/cli.js --site <url> --query "api key"` (faircraft extracts text even from broken markup) or fall back to `/models`.',
      ],
    },
    pitfalls: [
      'Кнопка «Copy» в тёмной теме часто копирует маску ••••; жми «Reveal» сначала.',
      'Иногда ключ привязан к проекту/workspace и нужен header `OpenAI-Organization` / `x-project-id`.',
    ],
    verify: 'curl -s <BASE_URL>/models -H "authorization: Bearer <KEY>"',
  }),
];

function accounts() { return ['accounts/fireworks/models/llama-v3p1-70b-instruct', 'accounts/fireworks/models/deepseek-v3p2']; }

export const PROVIDER_INDEX = Object.fromEntries(PROVIDERS.map((x) => [x.id, x]));

/** fuzzy-поиск по id/названию/дому — чтобы `--where clod` нашёл cloud-вендоров */
export function findProviders(query, limit = 8) {
  const q = String(query ?? '').toLowerCase().trim();
  if (!q) return PROVIDERS.slice(0, limit);
  const words = q.split(/[\s,;]+/).filter((w) => w.length > 2);
  const score = (x) => {
    let s = 0;
    if (x.id === q) s += 100;
    for (const syn of x.synonyms ?? []) {
      const t = String(syn).toLowerCase();
      if (t === q) s += 45;
      else if (t.includes(q) || q.includes(t)) s += 22;
      else if (words.some((w) => t.includes(w))) s += 12;
    }
    if (x.id.includes(q) || x.name.toLowerCase().includes(q)) s += 40;
    if (String(x.site).toLowerCase().includes(q)) s += 25;
    if ((x.models ?? []).some((m) => m.toLowerCase().includes(q))) s += 15;
    if ((x.keyPage ?? '').toLowerCase().includes(q) || (x.path ?? '').toLowerCase().includes(q)) s += 8;
    if (x.kind.toLowerCase().includes(q)) s += 10;
    if ((x.pitfalls ?? []).some((t) => t.toLowerCase().includes(q))) s += 4;
    return s;
  };
  return PROVIDERS.map((x) => [score(x), x]).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]).slice(0, limit).map(([, x]) => x);
}

/** готовый конфиг: profile JSON + env + CLI-строка */
export function configFor(idOrName, { model = null, name = 'andy', language = 'ru', deployment = null, key = null } = {}) {
  const hit = findProviders(idOrName, 1)[0];
  if (!hit) return { ok: false, error: `неизвестный сервис «${idOrName}». Есть: ${PROVIDERS.map((p2) => p2.id).join(', ')}` };
  const base = deployment ? hit.baseUrl.replace('<resource>', '<resource>') : hit.baseUrl;
  const mdl = model ?? hit.models?.[0] ?? null;
  const env = {};
  if (hit.keyEnv && !hit.keyEnv.startsWith('(')) env[hit.keyEnv] = key ?? `<вставь-ключ>`;
  if (base) env.LLM_BASE_URL = base;
  if (mdl) env.LLM_MODEL = mdl;
  return {
    ok: true,
    provider: hit.id,
    baseUrl: base || null,
    model: mdl,
    needsKey: !hit.offline,
    env,
    cli: base ? `node src/cli.js --host localhost --base ${base}${mdl ? ` --model ${mdl}` : ''} --language ${language}` : null,
    profile: {
      name: `${name}-${hit.id}`,
      language,
      model: base ? { url: base, model: mdl, api: hit.auth === 'none' ? 'openai' : hit.auth, ...(deployment ? { deployment } : {}) } : null,
      speak_model: hit.offline ? 'system' : 'openai/gpt-4o-mini-tts/alloy',
      ...(hit.offline ? { secondary: { enabled: true, baseUrl: base, model: mdl } } : {}),
    },
    where: { keyPage: hit.keyPage, path: hit.path, steps: hit.steps },
    verify: hit.verify,
  };
}
