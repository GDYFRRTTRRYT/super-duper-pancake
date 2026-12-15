/**
 * Врач конфигурации: пошаговая проверка «доходит ли запрос до сервиса» — env → DNS →
 * TCP → TLS → GET /models → 1 тестовый ответ. Каждый шаг отдельно, чтобы на кривой сети
 * было видно, где именно обрыв, а не просто «brain disconnected».
 */

import { lookup } from 'node:dns/promises';
import { connect } from 'node:net';
import { triage } from './triage.js';
import { findProviders, configFor } from './providers.js';

const step = (name, ok, detail, hint = null) => ({ name, ok, detail, hint });

/** отчёт всегда пригоден для UI: список сломанных шагов + одна строка-вывод */
function decorate(res, steps, L = (ru) => ru) {
  for (const st of steps) if (!st.ok && !st.hint) st.hint = L('смотри разбор ниже (--triage)', 'see the triage below (--triage)');
  const bad = steps.filter((st) => !st.ok);
  res.steps = steps;
  res.failed = bad.map((st) => st.name);
  res.problem = res.problem ?? (bad[0]?.name ?? null);
  res.summary = res.ok
    ? L(`всё в порядке: ${steps.length} шагов прошли`, `all good: ${steps.length} steps passed`)
    : L(`сломано на шаге «${bad[0]?.name}»: ${bad[0]?.detail}`, `failed at «${bad[0]?.name}»: ${bad[0]?.detail}`);
  return res;
}

/** человеческая подсказка по коду сетевой ошибки */
function netHint(err, known, L = (ru) => ru) {
  const code = String(err?.code ?? '');
  if (/ECONNREFUSED/i.test(code)) return tcpHint(known) ?? L('сервис не слушает этот порт: запусти его или поправь baseUrl', 'nothing listens on that port: start the service or fix baseUrl');
  if (/ENOTFOUND|EAI_AGAIN/i.test(code)) return L('домен не резолвится: проверь baseUrl и DNS/VPN', 'domain does not resolve: check baseUrl and DNS/VPN');
  if (/ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|AbortError/i.test(code + String(err?.name ?? ''))) return L('нет ответа: фаервол, прокси или сервис спит', 'no answer: firewall, proxy, or the service is asleep');
  if (/CERT|UNABLE_TO_VERIFY|SELF_SIGNED|TLS/i.test(code + String(err?.message ?? ''))) return L('TLS не проходит: самоподписанный сертификат или перехват трафика', 'TLS failed: self-signed cert or traffic interception');
  if (/401|403|invalid.*key|unauthorized/i.test(String(err?.message ?? '') + String(err?.body ?? ''))) return L('ключ не принят: пересоздай его на странице ключей', 'key rejected: recreate it on the keys page');
  return null;
}

/** @param {{provider?:string, baseUrl?:string, apiKey?:string, model?:string, fetchImpl?:function, timeoutMs?:number, env?:object, probe?:boolean}} o */
export async function doctor(o = {}) {
  const {
    provider = null, baseUrl = process.env.LLM_BASE_URL, apiKey = process.env.LLM_API_KEY,
    model = process.env.LLM_MODEL ?? null, fetchImpl = globalThis.fetch, timeoutMs = 8000,
    env = process.env, probe = true, lang = 'ru',
  } = o;
  const L = (ru, en) => (String(lang).startsWith('ru') ? ru : en);

  const known = provider ? findProviders(provider, 1)[0] : null;
  if (provider && !known) return { ok: false, steps: [step('provider', false, `неизвестный сервис «${provider}»`)], hint: `есть: ${findProviders('', 30).map((x) => x.id).join(', ')}` };

  const keyEnv = known?.keyEnv ?? 'LLM_API_KEY';
  const base = String(baseUrl || known?.baseUrl || '').replace(/\/+$/, '');
  const key = String(apiKey ?? (keyEnv && !keyEnv.startsWith('(') ? env[keyEnv] ?? env.LLM_API_KEY : '') ?? '');
  const offline = Boolean(known?.offline);
  const steps = [];

  steps.push(step('config', Boolean(base), `${known?.name ?? 'custom'} · ${base || L('нет baseUrl', 'no baseUrl')}`,
    base ? null : L(`укажи --base <url> или выбери сервис: --doctor ollama`, 'pass --base <url> or pick a service: --doctor ollama')));
  steps.push(step('key', offline || key.length > 8, offline ? L('ключ не нужен (локальный сервер)', 'no key needed (local server)') : `${keyEnv}: ${key ? mask(key) : L('пусто', 'empty')}`,
    offline ? null : (key ? null : L(`экспортируй ${keyEnv}=… (или --key)`, `export ${keyEnv}=… (or --key)`))));

  let host = null; let port = 443; let secure = true;
  try {
    const u = new URL(base);
    host = u.hostname; port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80); secure = u.protocol === 'https:';
    steps.push(step('url', true, `${host}:${port}${u.pathname !== '/' ? u.pathname : ''}`));
  } catch (err) {
    steps.push(step('url', false, err.message, L('baseUrl обязан быть полным http(s)://…/v1', 'baseUrl must be a full http(s)://…/v1')));
    return { ok: false, steps, triage: triage(err.message) };
  }

  if (!probe) return decorate({ ok: steps.every((x) => x.ok), lang, steps, base, model, provider: known?.id ?? 'custom' }, steps, L);

  // DNS (для localhost пропускаем)
  if (host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    steps.push(step('dns', true, L('локальный адрес — резолвить нечего', 'local address — nothing to resolve')));
  } else {
    try {
      const t0 = Date.now();
      const addr = await lookup(host);
      steps.push(step('dns', true, `${addr.address} (${Date.now() - t0} мс)`.replace(' мс', ' ms')));
    } catch (err) {
      steps.push(step('dns', false, err.code ?? err.message, L('проверь домен в baseUrl и сеть/VPN', 'check the domain in baseUrl and your network/VPN')));
      return finish(false, steps, err, known, L);
    }
  }

  // TCP
  const tcp = await tcpCheck(host, port, 2500);
  steps.push(step('tcp', tcp.ok, tcp.ok ? L('порт слушает', 'port is listening') : (tcp.code ?? tcp.message), tcp.ok ? null : tcpHint(known)));
  if (!tcp.ok) return finish(false, steps, tcp, known, L);

  if (secure) steps.push(step('tls', true, L('сертификат принят системным хранилищем', 'certificate trusted by the system store')));

  // /models
  let modelIds = [];
  const listPath = known?.modelList ?? '/models';
  if (listPath) {
    const r = await timedFetch(fetchImpl, `${base}${listPath}`, { headers: headers(key, known) }, timeoutMs);
    if (r.err) {
      steps.push(step('models', false, r.err.code ?? r.err.message, netHint(r.err, known, L)));
      return finish(false, steps, r.err, known, L);
    }
    const looksHtml = /<html|<!doctype/i.test(r.body);
    modelIds = parseModelIds(r.body);
    steps.push(step('models', r.status === 200 && !looksHtml && modelIds.length > 0,
      `HTTP ${r.status} · ${r.ms} ms · ${modelIds.length ? L('моделей: ', 'models: ') + modelIds.length : L('список пуст', 'empty list')}${looksHtml ? ' · ' + L('это HTML, не JSON', 'HTML instead of JSON') : ''}`,
      looksHtml ? L('baseUrl ведёт на веб-страницу, а не на API (нужен путь /v1)', 'baseUrl points at a web page, not the API (need …/v1)')
        : (r.status === 401 || r.status === 403 ? L('ключ не принят этим эндпоинтом', 'key rejected by this endpoint') : null)));
    if (looksHtml || r.status >= 400) return finish(false, steps, { message: `HTTP ${r.status}`, body: r.body.slice(0, 300) }, known, L);
  } else {
    steps.push(step('models', true, L('этот сервис не отдаёт /models — имена берутся из каталога', 'this service has no /models — take ids from its catalog')));
  }

  const chosen = model ?? known?.models?.[0] ?? modelIds[0] ?? null;
  const inList = !modelIds.length || modelIds.includes(chosen) || modelIds.some((m) => m.toLowerCase().includes(String(chosen).toLowerCase()));
  steps.push(step('model', Boolean(chosen) && inList, chosen ? `${chosen}${inList ? '' : L(' — нет в /models!', ' — not in /models!')}` : L('не задана', 'not set'),
    inList ? null : L('скопировать настоящее имя: ' + modelIds.slice(0, 6).join(', '), 'copy a real id: ' + modelIds.slice(0, 6).join(', '))));

  // один реальный ответ
  const ping = await timedFetch(fetchImpl, `${base}/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers(key, known) },
    body: JSON.stringify({ model: chosen, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
  }, timeoutMs + 4000);
  if (ping.err) {
    steps.push(step('reply', false, ping.err.code ?? ping.err.message, netHint(ping.err, known, L)));
    return finish(false, steps, ping.err, known, L);
  }
  const replyOk = ping.status === 200;
  const replyHint = replyOk ? null : ({
    400: L('модель не принимает запрос: проверь имя модели и /v1', 'the model rejects the request: check the model id and /v1'),
    401: L('ключ не принят: пересоздай на странице ключей, проверь переменную окружения', 'key rejected: recreate it on the keys page, check the env var'),
    402: L('кончились кредиты: пополните баланс сервиса', 'out of credits: top up the provider balance'),
    403: L('ключ не имеет доступа к этой модели (проект/регион/plan)', 'key lacks access to this model (project/region/plan)'),
    404: L('нет такой модели/маршрута: сверь model с каталогом сервиса', 'no such model/route: compare model with the catalog'),
    429: L('квота/rate limit: снизь параллельность или попроси лимит', 'rate limit: lower concurrency or ask for a quota'),
    500: L('беда на стороне сервиса — проверь status page', 'provider-side failure — check the status page'),
    502: L('bad gateway: прокси/CDN не дождался апстрима', 'bad gateway: proxy/CDN could not reach upstream'),
    503: L('перегружено или модель не развёрнута', 'overloaded or the model is not deployed'),
  })[ping.status] ?? L('смотри тело ответа выше', 'see the response body above');
  steps.push(step('reply', replyOk, `HTTP ${ping.status} · ${ping.ms} ms${replyOk ? '' : ` · ${ping.body.slice(0, 160)}`}`, replyHint));

  const ok = steps.every((s) => s.ok);
  return decorate({
    ok, lang, steps, base, model: chosen, provider: known?.id ?? 'custom', models: modelIds.slice(0, 20),
    config: configFor(known?.id ?? 'custom', { model: chosen }),
    problem: ok ? null : firstBad(steps)?.name ?? null,
    triage: ok ? null : triage(firstBad(steps)?.detail ?? '', { lang }),
  }, steps, L);
}

function finish(ok, steps, err, known, L = (ru) => ru) {
  const raw = `${err?.code ?? ''} ${err?.message ?? ''} ${err?.body ?? ''}`;
  const bad = firstBad(steps);
  if (bad && !bad.hint) bad.hint = L('смотри --triage ниже', 'see --triage below');
  return decorate({
    ok: false, provider: known?.id ?? 'custom',
    problem: bad?.name ?? 'unknown',
    triage: triage(raw || err?.message || '', { lang: L('ru', 'en') === 'ru' ? 'ru' : 'en' }),
    raw: String(raw).trim().slice(0, 400),
  }, steps, L);
}

function tcpHint(known) {
  if (!known) return 'запусти локальный сервер модели или поправь --base';
  const byId = {
    ollama: 'ollama serve + ollama list; baseUrl = http://127.0.0.1:11434/v1',
    lmstudio: 'LM Studio → Developer → Local Server → Start (порт 1234)',
    llamacpp: 'llama-server -m model.gguf --port 8080, baseUrl = http://127.0.0.1:8080/v1',
    vllm: 'vllm serve <repo/model> --port 8000, baseUrl = http://127.0.0.1:8000/v1',
    koboldcpp: 'KoboldCpp → включить OpenAI-compatible endpoint (порт 5001)',
  };
  return byId[known.id] ?? `${known.name}: сверь baseUrl со страницы «${known.path}» (--where ${known.id})`;
}

async function tcpCheck(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const sock = connect({ host, port });
    const t = setTimeout(() => { sock.destroy(); resolve({ ok: false, code: 'ETIMEDOUT', port, message: `порт ${port} не отвечает ${timeoutMs} мс` }); }, timeoutMs);
    sock.once('connect', () => { clearTimeout(t); sock.destroy(); resolve({ ok: true }); });
    sock.once('error', (err) => { clearTimeout(t); resolve({ ok: false, code: err.code ?? err.name, message: err.message }); });
  });
}

async function timedFetch(fetchImpl, url, init, timeoutMs) {
  const t0 = Date.now();
  if (typeof fetchImpl !== 'function') return { err: { code: 'NO_FETCH', message: 'fetch недоступен' }, status: 0, body: '', ms: 0 };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    clearTimeout(timer);
    const body = String(await res.text().catch(() => '')).slice(0, 4000);
    return { status: res.status, body, ms: Date.now() - t0 };
  } catch (err) { return { err, status: 0, body: '', ms: Date.now() - t0 }; }
}

function headers(key, known) {
  if (known?.auth === 'none' || !key) return {};
  if (known?.auth === 'x-api-key') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  if (known?.auth === 'header') return { 'api-key': key };
  return { authorization: `Bearer ${key}` };
}

export function parseModelIds(body) {
  try {
    const j = JSON.parse(body);
    const arr = j?.data ?? j?.models ?? j ?? [];
    if (!Array.isArray(arr)) return [];
    return arr.map((m) => (typeof m === 'string' ? m : m?.id ?? m?.name ?? m?.model)).filter(Boolean).slice(0, 200);
  } catch { return []; }
}

const firstBad = (steps) => steps.find((s) => !s.ok) ?? null;
const mask = (k) => (k.length <= 10 ? k : `${k.slice(0, 6)}…${k.slice(-4)}`);
const EN_ONLY = 0;

export function doctorText(report) {
  const L = (ru, en) => (String(report.lang ?? 'ru').startsWith('ru') ? ru : en);
  const lines = [`${report.ok ? '✓OK' : '✗'} ${report.provider} · ${report.base ?? ''}`];
  for (const s of report.steps) lines.push(`  ${s.ok ? '✓' : '✗'} ${s.name.padEnd(7)} ${s.detail}${s.hint ? ` → ${s.hint}` : ''}`);
  if (report.models?.length) lines.push(`  ${L('модели', 'models')}: ${report.models.slice(0, 8).join(', ')}${report.models.length > 8 ? ' …' : ''}`);
  if (report.triage?.matches?.length) for (const m of report.triage.matches) lines.push(`  ! ${m.title}: ${m.do[0]}`);
  if (report.triage && !report.triage.ok && report.raw) lines.push(`  ${L('контекст ошибки', 'error context')}: ${report.raw.slice(0, 160)}`);
  else if (report.triage?.ok) lines.push(`  ${L('подсказка', 'hint')}: ${report.triage.hint ?? ''}`);
  return lines.join('\n');
}
