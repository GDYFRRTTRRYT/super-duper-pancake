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
  /** 'idle': мозг лег → стоим и ждём; 'fallback': детерминированный слой (старое поведение) */
  offlinePolicy = 'idle',
  offlineGraceMs = 60000,
  idlePollMs = 1000,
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
    versionInfo: knowledge.version, stream, toolsVerbose,
    offlinePolicy, offlineGraceMs, idlePollMs,
  });

  // мозг лег → тело тоже стоит: автономная копка включится сама, когда транспорт ответит
  if (brain && offlinePolicy === 'idle') {
    const prev = brain.onStateChange;
    brain.onStateChange = (state, reason) => {
      autonomy.setEnabled(state === 'online');
      if (state === 'online' && reason !== 'ok') guard.once('brain', `мозг вернулся (${reason})`, { level: 'log' });
      prev?.(state, reason);
    };
  }

  return {
    bot, gate, perception, auditor, brain, guard, kb, session, agent, tools, knowledge, autonomy,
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
