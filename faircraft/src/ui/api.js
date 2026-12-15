/**
 * API интерфейса: один слой функций, который используют и Electron (через IPC),
 * и браузер (через HTTP в src/ui/server.js). Никаких прямых вызовов модели из окна —
 * все действия идут через тот же Agent → FairPlayGate.
 */

import { createI18n, LANGUAGE_LIST } from '../i18n.js';
import { PROVIDERS, findProviders, configFor } from '../help/providers.js';
import { whereCard, configGuide } from '../help/guide.js';
import { triage, TRIAGE_IDS } from '../help/triage.js';
import { doctor, doctorText } from '../help/doctor.js';
import { readHelpSite, bundleForHost } from '../help/site.js';
import { corpusSize, expandAll, INTENTS, CORPUS_LANGS } from '../brain/corpus.js';
import { BLUEPRINT_NAMES } from '../brain/holo.js';
import { OPENAI_DOCS } from './constants.js';

const ok = (x) => ({ ok: true, ...x });

/** @param {{stack:object, bus?:object, startedAt?:number, log?:function}} o */
export function createApi({ stack, bus = null, startedAt = Date.now(), log = () => {} }) {
  const routes = {
    /** состояние всего стека — главный экран */
    'GET /state': async () => {
      const { agent, secondary, tts, holo, gate, brain, versionInfo, rules } = parts(stack);
      const hz = agent.hazards?.() ?? { score: 0, list: [], worst: null, reflex: { action: 'none' } };
      return ok({
        name: agent.name, role: agent.role?.personality ?? null,
        language: agent.i18n.lang, languages: LANGUAGE_LIST, languageName: agent.i18n.name,
        ui: agent.i18n.uiAll?.() ?? null,
        version: { requested: versionInfo?.requested, resolved: versionInfo?.resolved, protocol: versionInfo?.protocol, note: versionInfo?.versionsNote, newerThanDataset: Boolean(versionInfo?.newerThanDataset), minecraftData: versionInfo?.minecraftDataVersion },
        rules: { reach: rules?.reach, dig: { unbreakable: rules?.dig?.unbreakable?.size ?? 0 } },
        gate: gate?.summary?.() ?? null,
        refusals: (gate?.denials ?? []).slice(-12).map((d) => ({
          at: d.at, code: d.code, cheat: d.cheat ?? null, action: d.action ?? null,
          reason: String(d.reason ?? '').slice(0, 160), raw: String(d.raw ?? '').slice(0, 120),
        })),
        settings: {
          language: agent.i18n.lang,
          offlinePolicy: agent.offlinePolicy ?? stack.offlinePolicy ?? 'secondary',
          secondaryEnabled: Boolean(secondary?.enabled),
          thinkAloud: secondary?.thinkAloud ?? false,
          hazardsEnabled: secondary?.useHazards ?? true,
          riskThreshold: secondary?.riskThreshold ?? null,
          modelMovement: Boolean(stack.policy?.modelMovement ?? false),
          approachLimit: stack.policy?.approachLimit ?? null,
          hologram: Boolean(agent.hologram ?? true),
          ttsEngine: tts?.engine ?? 'none',
          ttsEnabled: Boolean(tts?.enabled ?? false),
        },
        brain: { online: brain?.online !== false && !brain?.isOffline?.(), stats: brain?.stats?.() ?? null, speed: brain?.speed?.() ?? null, errors: brain?.errors?.slice(-4) ?? [] },
        offline: agent.offlineReport?.() ?? null,
        secondary: secondary?.report?.() ?? 'выключен',
        hazards: { score: Number(hz.score.toFixed(1)), list: hz.list.map((h) => ({ kind: h.kind, distance: h.distance ?? null, detail: h.advice ?? null })), reflex: hz.reflex },
        holo: holo?.report?.() ?? null,
        inventory: stack.bot.inventoryList?.() ?? [],
        position: stack.bot.state?.() ?? null,
        voice: {
          engine: tts?.engine ?? 'none', library: tts?.lib?.list?.().length ?? 0,
          corpus: corpusSize(agent.i18n.lang), corpusTotal: Object.fromEntries(CORPUS_LANGS.map((l) => [l, corpusSize(l)])),
          stats: tts?.stats ?? null,
        },
        uptimeMs: Date.now() - startedAt,
        blueprints: BLUEPRINT_NAMES,
      });
    },

    /** чат/команда игрока → ответ + действия */
    'POST /chat': async ({ text }) => {
      if (!text) throw new Error('нужен текст');
      const r = await stack.agent.handle(String(text));
      bus?.emit?.('chat', { me: String(text), ...shape(r) });
      return ok(shape(r));
    },

    /** цель целиком: мозг + вторичный интеллект на случай офлайна */
    'POST /goal': async ({ text, maxIterations = 8 }) => {
      if (!text) throw new Error('нужна цель');
      const r = await stack.agent.runGoal(String(text), { maxIterations: Number(maxIterations) || 8 });
      bus?.emit?.('goal', { text: String(text), outcome: r.outcome, iterations: r.history?.length ?? 0 });
      return ok({ outcome: r.outcome, history: (r.history ?? []).map((h) => h.line), secondary: stack.secondary?.report?.() ?? null });
    },

    /** голограмма: ASCII-кадры + список клеток для 3D-канвы + очередь стройки */
    'GET /holo': async ({ levels = 3, span = 6, turns = 1, down = 1 }) => {
      const { agent, holo } = parts(stack);
      const obs = await agent.observe();
      holo.remember(obs);
      const cells = [...holo.cells.entries()].slice(-2500).map(([k, c]) => {
        const [x, y, z] = k.split(',').map(Number);
        return { x, y, z, name: c.name, conf: Number(c.conf.toFixed(2)) };
      });
      return ok({ origin: holo.origin, frames: holo.frames({ levels: Number(levels) || 3, span: Number(span) || 6, turns: Number(turns) || 4, down: Number(down) ?? 1 }),
      cells, floors: holo.hologram({ levels: Number(levels) || 3, span: Number(span) || 6 }).split('\n'), valuables: holo.rememberedValuables(), prompt: holo.renderPrompt({ levels: 2, span: 4 }) });
    },

    /** мысленная постройка: чертёж → голограмма → очередь блоков */
    'POST /holo/blueprint': async ({ name = 'shelter', size = 3, at = null, build = false }) => {
      const { agent, holo } = parts(stack);
      const origin = at ?? agent.bot.state?.().feet ?? { x: 0, y: 64, z: 0 };
      const bp = holo.blueprint(String(name), { at: origin, size: Number(size) || 3 });
      if (!bp.ok) return { ok: false, error: bp.error, blueprints: BLUEPRINT_NAMES };
      const queue = holo.buildQueue(bp, { inventory: agent.bot.inventoryList?.() ?? [], recipes: agent.recipes });
      let executed = null;
      if (build) {
        executed = [];
        for (const step of queue.place.slice(0, 40)) {
          const have = (agent.bot.inventoryList?.() ?? []).find((i) => i.name === step.item)?.count ?? 0;
          if (!have) { executed.push({ ...step, skipped: 'нет материала' }); continue; }
          const r = await agent.execute('place', [`${step.x},${step.y},${step.z}`, 'up', step.item]);
          executed.push({ ...step, ok: Boolean(r?.ok), code: r?.code ?? null });
          if (r?.ok) holo.remember({ feet: origin, visible_blocks: [{ ...step, name: step.item, solid: true }] });
        }
      }
      const real = holo.diff(bp, agent.bot.world);
      bus?.emit?.('blueprint', { name, cells: bp.cells.length });
      return ok({ name, cells: bp.cells, need: bp.need, hologram: bp.hologram, queue: { gather: queue.gather, place: queue.place.length, total: queue.total }, diff: real, executed });
    },

    /** мысли вторичного интеллекта (вслух) */
    'GET /thoughts': async () => ok({ thoughts: (stack.secondary?.thoughts ?? []).slice(-60), intents: INTENTS, corpus: corpusSize(stack.agent.i18n.lang) }),

    /** лента действий + отказов гейта */
    'GET /actions': async () => {
      const { agent, gate } = parts(stack);
      return ok({
        trace: (agent.trace ?? []).slice(-60),
        actions: (stack.bot.actions ?? []).slice(-40),
        chat: (stack.bot.chatLog ?? []).slice(-40),
        gate: gate?.summary?.() ?? null,
        refusals: (gate?.denials ?? []).slice(-40),
      });
    },

    /** сказать вслух (проверка озвучки без whole-агента) */
    'POST /speak': async ({ text, intent = 'chat' }) => {
      const tts = stack.tts;
      if (!tts) return { ok: false, error: 'озвучка выключена (tts.enabled=false)' };
      const r = await tts.speak(String(text ?? ''), { intent, lang: stack.agent.i18n.bcp47 });
      return ok(r);
    },

    'GET /voices': async () => {
      const { tts, agent } = parts(stack);
      return ok({
        engine: tts?.engine ?? 'none', voiceTag: agent.i18n.voiceTag, language: agent.i18n.lang,
        lines: (tts?.lib?.list?.() ?? []).filter((l) => l.lang === agent.i18n.lang),
        corpus: corpusSize(agent.i18n.lang),
        sample: expandAll(agent.i18n.lang, 'think', { cap: 12 }).slice(0, 8),
      });
    },

    /** настройки на лету: язык, политика офлайна, второй ИИ, движок озвучки */
    'POST /settings': async (patch = {}) => {
      const { agent, secondary, tts } = parts(stack);
      const applied = {};
      if (patch.language) {
        agent.i18n = createI18n({ language: patch.language });
        agent.tools.describe({ i18n: agent.i18n });
        secondary?.setLanguage?.(agent.i18n.lang);
        applied.language = agent.i18n.lang;
      }
      if (patch.offlinePolicy) { agent.offlinePolicy = String(patch.offlinePolicy); applied.offlinePolicy = agent.offlinePolicy; }
      if (typeof patch.secondaryEnabled === 'boolean') { secondary?.setEnabled?.(patch.secondaryEnabled); applied.secondaryEnabled = Boolean(secondary?.enabled); }
      if (typeof patch.thinkAloud === 'boolean' && secondary) { secondary.thinkAloud = patch.thinkAloud; applied.thinkAloud = patch.thinkAloud; }
      if (typeof patch.hazardsEnabled === 'boolean' && secondary) { secondary.useHazards = patch.hazardsEnabled; applied.hazardsEnabled = patch.hazardsEnabled; }
      if (patch.ttsEngine && tts) { tts.setEngine(String(patch.ttsEngine)); applied.ttsEngine = tts.engine; }
      if (patch.hologram !== undefined) { agent.hologram = Boolean(patch.hologram); applied.hologram = agent.hologram; }
      if (patch.autonomy !== undefined && stack.autonomy) { stack.autonomy.setEnabled(Boolean(patch.autonomy)); applied.autonomy = stack.autonomy.enabled !== false; }
      bus?.emit?.('settings', applied);
      return ok({ applied, state: await routes['GET /state']() });
    },

    /** --- помощь: как создать конфигурацию и где на сайте разработчика ключ --- */
    'GET /help': async () => ok({
      providers: PROVIDERS.map((x) => ({ id: x.id, name: x.name, kind: x.kind, site: x.site, keyPage: x.keyPage, baseUrl: x.baseUrl, needsKey: !x.offline, compatible: x.compatible })),
      guide: configGuide({ lang: stack.agent.i18n.lang }),
      triageIds: TRIAGE_IDS,
      envSeen: ['LLM_API_KEY', 'LLM_BASE_URL', 'LLM_MODEL', 'OPENAI_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'OLLAMA_HOST']
        .filter((k) => process.env[k]) .map((k) => ({ k, set: true, hint: k === 'LLM_API_KEY' ? 'ключ есть' : k === 'OLLAMA_HOST' ? 'ollama' : 'задано' })),
      docs: OPENAI_DOCS,
    }),

    'GET /help/where': async ({ q = '' }) => ok({ query: q, found: findProviders(q, 8).map((x) => x.id), card: whereCard(q || 'openai', { lang: stack.agent.i18n.lang }) }),

    'POST /help/config': async ({ provider = 'ollama', model = null, name = 'andy' } = {}) => ok({ config: configFor(provider, { model, name, language: stack.agent.i18n.lang }) }),

    'POST /help/doctor': async ({ provider = null, baseUrl = null, apiKey = null, model = null } = {}) => {
      const report = await doctor({ provider, baseUrl: baseUrl || undefined, apiKey: apiKey || process.env.LLM_API_KEY, model: model || undefined, lang: stack.agent.i18n.lang, timeoutMs: 8000 });
      // ok:true = врач отработал; вывод проверки лежит в report.ok
      return ok({ report, passed: Boolean(report.ok), text: doctorText(report), problem: report.problem, failed: report.failed });
    },

    /** чтение сайта разработчика — устойчивое к кривой вёрстке, с офлайн-фолбэком */
    'POST /help/site': async ({ url, query = 'api key base url token endpoint' } = {}) => {
      const host = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } })();
      const r = await readHelpSite({
        url, query, cacheDir: '.faircraft/help-cache',
        bundle: (u) => bundleForHost(new URL(u).hostname.replace(/^www\./, ''), PROVIDERS),
      });
      log(`site ${r.via} ${r.url} (${r.chars ?? 0} симв.)`);
      return ok(r);
    },

    'POST /help/triage': async ({ text = '' } = {}) => ok(triage(String(text), { lang: stack.agent.i18n.lang })),
  };

  async function call(method, path, body = {}) {
    const [route, qs] = String(path).split('?');
    const params = Object.fromEntries(new URLSearchParams(qs ?? ''));
    const key = `${method} ${route}`;
    const fn = routes[key];
    if (!fn) return { ok: false, error: `нет такого маршрута: ${key}`, routes: Object.keys(routes) };
    try { return await fn({ ...params, ...body }); } catch (err) {
      log(`${key}: ${err.message}`);
      return { ok: false, error: err.message, route: key };
    }
  }

  return { routes, call, list: () => Object.keys(routes) };
}

function parts(stack) {
  return {
    agent: stack.agent, secondary: stack.secondary ?? stack.agent?.secondary ?? null,
    tts: stack.tts, holo: stack.holo ?? stack.agent?.holo, gate: stack.gate, brain: stack.brain,
    versionInfo: stack.knowledge?.version ?? stack.agent?.versionInfo, rules: stack.agent?.rules ?? stack.rules,
  };
}

function shape(r) {
  if (!r) return { mode: 'none' };
  const acted = r.results ?? (r.result ? [r.result] : []);
  return {
    mode: r.mode, ok: r.ok ?? (acted.length ? acted.every((x) => x?.ok !== false) : true), text: r.text ?? null, outcome: r.result?.outcome ?? null,
    results: (r.results ?? (r.result ? [r.result] : [])).map((x) => ({ name: x?.name ?? null, ok: x?.ok, code: x?.code ?? null, reason: x?.reason ?? null })).slice(0, 20),
    secondary: r.mode === 'secondary' ? r.result : null,
  };
}
