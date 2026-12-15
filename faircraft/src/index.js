/**
 *faircraft — единая сборка: тело + мозг + гейт честности.
 *
 * Использование (headless, для тестов и ботов без Minecraft):
 *   import { createStack } from 'faircraft';
 *   const stack = createStack({ world, bot, transport });
 *   await stack.agent.runGoal('добыть 8 cobblestone');
 *
 * С реальным сервером:
 *   const { bot, stack } = await startFairBot({ host, port, username, world, transport });
 */

import { SimpleWorld } from './fairness/world.js';
import { FairPlayGate } from './fairness/gate.js';
import { Perception } from './fairness/perception.js';
import { MotionAuditor } from './fairness/physics.js';
import { Brain } from './brain/client.js';
import { SecondaryMind } from './brain/secondary.js';
import { createI18n, normalizeLanguage, LANGS, LANGUAGE_LIST } from './i18n.js';
import { createTts, detectEngine, ENGINES, scanVoiceDir } from './tts.js';
import { HoloMind, BLUEPRINTS, BLUEPRINT_NAMES } from './brain/holo.js';
import { perceiveHazards, safePath, HOSTILE } from './brain/hazards.js';
import { corpusSize, expandAll, INTENTS, line as corpusLine } from './brain/corpus.js';
import { LogGate } from './brain/guard.js';
import { KnowledgeBase } from './brain/memory.js';
import { Session } from './brain/session.js';
import { Agent } from './agent.js';
import { Autonomy, MOVEMENT } from './autonomy.js';
import { ToolRegistry } from './tools.js';
import { VANILLA } from './fairness/rules.js';
import { rulesFor, loadData } from './data/version.js';
import { RecipeBook } from './data/recipes.js';
import { TutorialLibrary } from './data/tutorials.js';
import { createWebSearch } from './brain/websearch.js';

export {
  VANILLA, SimpleWorld, FairPlayGate, Perception, MotionAuditor, Autonomy, MOVEMENT,
  Brain, LogGate, KnowledgeBase, Session, Agent, ToolRegistry,
  rulesFor, loadData, RecipeBook, TutorialLibrary, createWebSearch,
};
export { ResponseCache } from './brain/cache.js';
export { createFakeBot, FakeClock } from './body/fake.js';
export { openaiTransport, fetchTransport, mockStreamTransport } from './brain/transports.js';
export { SecondaryMind, resolveItemName, requiredTool } from './brain/secondary.js';
export { createI18n, normalizeLanguage, LANGS, LANGUAGE_LIST } from './i18n.js';
export { createTts, detectEngine, ENGINES, scanVoiceDir } from './tts.js';
export { HoloMind, BLUEPRINTS, BLUEPRINT_NAMES } from './brain/holo.js';
export { perceiveHazards, safePath, icicleThreat, lavaThreat, mobThreat, HOSTILE } from './brain/hazards.js';
export { corpusSize, expandAll, INTENTS, line as corpusLine, thought as corpusThought } from './brain/corpus.js';
export { PROVIDERS, findProviders, configFor } from './help/providers.js';
export { whereCard, configGuide } from './help/guide.js';
export { triage, TRIAGE_IDS } from './help/triage.js';
export { doctor, doctorText } from './help/doctor.js';
export { readHelpSite, extractText, answerFrom, decodeBody, harvestFacts, bundleForHost } from './help/site.js';

/**
 * Знания по версии: все рецепты + все туториалы + поиск в интернете.
 * @param {string} version «1.8.9», «1.21.6», «26.1», «latest» — что угодно,
 *   неизвестная версия разрешается в ближайшую датасета (versionsNote об этом скажет).
 */
export function createKnowledge({ version = 'latest', search = null, tutorials = null, log = () => {} } = {}) {
  const data = loadData(version);
  const recipes = new RecipeBook({ version: data.resolved, data });
  return {
    version: data,
    rules: rulesFor(version),
    recipes,
    tutorials: tutorials ?? new TutorialLibrary(),
    search: search === false ? null : (search ?? createWebSearch({ log })),
  };
}

/** @returns {{gate,perception,auditor,brain,guard,kb,session,agent,tools,report}} */
export function createStack({
  world = new SimpleWorld(),
  bot,
  transport,
  name = 'andy',
  role = null,
  dir = '.faircraft',
  rules = null,
  version = process.env.MC_VERSION ?? 'latest',
  knowledge: knowledgeIn = null,
  search = null,
  fast = true,
  stream = true,
  toolsVerbose = false,
  /** 'secondary' (default): включается второй ИИ и доделывает цель; 'idle': стоим молча; 'fallback': intents-слой */
  offlinePolicy = 'secondary',
  offlineGraceMs = 60000,
  idlePollMs = 1000,
  /** настройки вторичного интеллекта: { enabled, transport | baseUrl+model+apiKey, maxSteps, yieldOnRecovery } */
  secondary: secondaryIn = {},
  /** язык агента: 'ru' | 'en' | 'de' | 'uk' | 'tr' (как settings.language в mindcraft) */
  language = process.env.FAIRCRAFT_LANGUAGE ?? 'ru',
  /** озвучка: { enabled, engine: 'auto'|'openai'|'edge'|'system'|'none', voiceDir, speakModel, voiceTag } */
  tts: ttsIn = {},
  /** голограмма мира (память + чертежи). Своя или общая с вторичным интеллектом */
  holo = null,
  /** показывать модели ASCII-голограмму и опасности в системном промпте */
  hologram = true, hazardSense = true,
  policy: policyIn = {},
  mode = 'strict',
  guardOptions = {},
  brainOptions = {},
  log = (m) => console.log(`[${name}] ${m}`),
  clock = bot?.clock,
  // можно передать готовые gate/perception/auditor/guard — нужно, когда тело
  // (attachFairPlay) строится раньше стека
  gate: gateIn = null, perception: perceptionIn = null, auditor: auditorIn = null, guard: guardIn = null,
} = {}) {
  if (!bot) throw new Error('createStack: нужен bot (createFakeBot или mineflayer + attachFairPlay)');

  // знания = версия игры → правила (рич/харднес) + книга рецептов + туториалы + поиск
  const knowledge = knowledgeIn ?? createKnowledge({ version, search, log });
  const rulesAll = rules ?? knowledge.rules ?? VANILLA;

  const policy = {
    // модель не ходит по своей команде; двигается только автономный слой тела
    modelMovement: Boolean(role?.policy?.modelMovement ?? false),
    // автономия: off | visible-only | free
    autonomyMovements: role?.policy?.movements ?? MOVEMENT.VISIBLE_ONLY,
    autoMine: role?.policy?.autoMine !== false,
    approachLimit: role?.policy?.approachLimit ?? 16,
    valuable: role?.policy?.valuable,
    ...policyIn,
  };
  const guard = guardIn ?? new LogGate({ now: clock?.now, ...guardOptions });
  const gate = gateIn ?? new FairPlayGate({
    world, rules: rulesAll, mode,
    policy: { ...policyIn, approachAllowed: policy.autonomyMovements !== MOVEMENT.OFF },
    log: (m) => guard.once('gate', m, { level: 'log' }),
    now: clock?.now,
  });
  const perception = perceptionIn ?? new Perception({ world, rules: rulesAll, radius: role?.view?.radius ?? rulesAll.view.radiusBlocks });
  const auditor = auditorIn ?? new MotionAuditor({ world, rules: rulesAll, log: (m) => guard.once('physics', m, { level: 'log' }), now: clock?.now });
  const i18n = createI18n({ language: role?.language ?? language });
  const tts = ttsIn.enabled === false ? null : createTts({
    voiceDir: ttsIn.voiceDir ?? 'voices',
    language: i18n.lang,
    voiceTag: ttsIn.voiceTag ?? i18n.voiceTag,
    engine: ttsIn.engine ?? 'auto',
    speakModel: ttsIn.speakModel ?? role?.speak_model ?? null,
    baseUrl: ttsIn.baseUrl, apiKey: ttsIn.apiKey, fetchImpl: ttsIn.fetchImpl, playImpl: ttsIn.playImpl,
    log: (m) => guard.once('tts', m, { level: 'log' }),
  });
  const holoMind = holo ?? new HoloMind({});
  const kb = new KnowledgeBase({ dir: `${dir}/kb`, name: role?.kb ?? 'common' });
  const session = new Session({ dir: `${dir}/sessions`, name });
  const brain = transport ? new Brain({ transport, guard, cache: fast ? undefined : false, ...brainOptions, now: clock?.now }) : null;
  const tools = new ToolRegistry(undefined, { modelMovement: policy.modelMovement, knowledge: Boolean(knowledge.recipes) });

  // тело должно крафтить по тем же данным версии, что и книга: иначе «рецепты есть, а крафт нет»
  if (knowledge.recipes && typeof bot.attachRecipes === 'function') bot.attachRecipes(knowledge.recipes);
  gate.setState(bot.state?.() ?? {});
  if (typeof bot.onTick === 'function') {
    bot.onTick((s) => { gate.setState(s); auditor.tick(s); });
  }

  const autonomy = new Autonomy({
    bot, gate, perception, kb, rules: rulesAll,
    movements: policy.autonomyMovements,
    autoMine: policy.autoMine,
    valuable: policy.valuable,
    approachLimit: policy.approachLimit,
    log: (m) => guard.once('autonomy', m),
  });
  const agent = new Agent({
    name, role, bot, gate, perception, brain, kb, session, guard, tools,
    rules: rulesAll, policy, autonomy, log,
    recipes: knowledge.recipes, search: knowledge.search, tutorials: knowledge.tutorials,
    versionInfo: knowledge.version, stream, toolsVerbose, i18n, tts, holo: holoMind, hologram, hazardSense,
    offlinePolicy, offlineGraceMs, idlePollMs,
  });

  // вторичный интеллект: включается, когда основной мозг лёг (и выключается одной настройкой)
  let secondaryMind = null;
  if (offlinePolicy === 'secondary' && secondaryIn.enabled !== false) {
    const secTransport = secondaryIn.transport
      ?? ((secondaryIn.baseUrl || secondaryIn.model)
        ? openaiTransport({ baseUrl: secondaryIn.baseUrl, model: secondaryIn.model, apiKey: secondaryIn.apiKey })
        : null);
    const secBrain = secTransport ? new Brain({ transport: secTransport, guard, now: clock?.now, cache: fast ? undefined : false }) : null;
    secondaryMind = new SecondaryMind({
      name: secondaryIn.name ?? `${name}-2`, agent, recipes: knowledge.recipes, brain: secBrain,
      maxSteps: secondaryIn.maxSteps ?? 120, yieldOnRecovery: secondaryIn.yieldOnRecovery !== false,
      holo: holoMind, language: secondaryIn.language ?? i18n.lang,
      hazards: secondaryIn.hazards !== false, thinkAloud: secondaryIn.thinkAloud !== false,
      riskThreshold: secondaryIn.riskThreshold ?? 6, lookahead: secondaryIn.lookahead ?? 3,
      log: (m) => guard.once('secondary', m),
    });
    agent.secondary = secondaryMind;
  }

  // мозг лег → тело тоже стоит: автономная копка включится сама, когда транспорт ответит
  if (brain && offlinePolicy !== 'fallback') {
    const prev = brain.onStateChange;
    brain.onStateChange = (state, reason) => {
      autonomy.setEnabled(state === 'online');
      if (state === 'online' && reason !== 'ok') guard.once('brain', `мозг вернулся (${reason})`, { level: 'log' });
      prev?.(state, reason);
    };
  }

  return {
    bot, gate, perception, auditor, brain, guard, kb, session, agent, tools, knowledge, autonomy,
    secondary: secondaryMind, i18n, tts, holo: holoMind,
    report() {
      return {
        agent: name,
        fairness: gate.summary(),
        perception: { visible: perception.visible.size, xrayAttempts: perception.xrayAttempts, scans: perception.scans },
        physics: auditor.report(),
        autonomy: autonomy.report(),
        vision: { frames: perception.frames ?? 0, lastDiff: perception.lastDiff ?? null },
        noise: guard.counts(),
        brain: brain ? { state: brain.state, calls: brain.calls, retries: brain.retries, probes: brain.probes, idleMs: brain.idleMs, outages: brain.outages.length, speed: brain.speed?.() ?? null } : 'нет LLM (только intents-слой)',
        offline: { policy: offlinePolicy, idleSpans: agent.idle.spans, idleMs: Math.round(agent.idle.ms), resumed: agent.idle.resumed },
        secondary: secondaryMind ? secondaryMind.report() : (offlinePolicy === 'secondary' ? 'выключен (secondary.enabled=false)' : 'не используется'),
        voice: { language: i18n.lang, languageName: i18n.name, voiceTag: i18n.voiceTag, corpus: corpusSize(i18n.lang), tts: tts ? tts.report() : 'выключена' },
        holo: holoMind.report(), hazards: agent.hazards?.().score ?? 0,
        knowledge: {
          version: knowledge.version?.resolved ?? version,
          requested: knowledge.version?.requested ?? version,
          recipes: knowledge.recipes?.stats?.() ?? null,
          tutorials: knowledge.tutorials?.stats?.() ?? null,
          search: knowledge.search ? 'включён (!search, !read)' : 'выключен',
          note: knowledge.version?.versionsNote ?? null,
        },
      };
    },
  };
}
