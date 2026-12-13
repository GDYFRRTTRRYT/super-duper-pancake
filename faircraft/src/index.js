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
import { ToolRegistry } from './tools.js';
import { VANILLA } from './fairness/rules.js';

export {
  VANILLA, SimpleWorld, FairPlayGate, Perception, MotionAuditor,
  Brain, LogGate, KnowledgeBase, Session, Agent, ToolRegistry,
};
export { createFakeBot, FakeClock } from './body/fake.js';
export { openaiTransport, fetchTransport } from './brain/transports.js';

/** @returns {{gate,perception,auditor,brain,guard,kb,session,agent,tools,report}} */
export function createStack({
  world = new SimpleWorld(),
  bot,
  transport,
  name = 'andy',
  role = null,
  dir = '.faircraft',
  rules = VANILLA,
  policy = {},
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

  const guard = guardIn ?? new LogGate({ now: clock?.now, ...guardOptions });
  const gate = gateIn ?? new FairPlayGate({
    world, rules, policy, mode, log: (m) => guard.once('gate', m, { level: 'log' }),
    now: clock?.now,
  });
  const perception = perceptionIn ?? new Perception({ world, rules, radius: role?.view?.radius ?? rules.view.radiusBlocks });
  const auditor = auditorIn ?? new MotionAuditor({ world, rules, log: (m) => guard.once('physics', m, { level: 'log' }), now: clock?.now });
  const kb = new KnowledgeBase({ dir: `${dir}/kb`, name: role?.kb ?? 'common' });
  const session = new Session({ dir: `${dir}/sessions`, name });
  const brain = transport ? new Brain({ transport, guard, ...brainOptions, now: clock?.now }) : null;
  const tools = new ToolRegistry(role?.tools ? CORE_WITH(role.tools) : undefined);

  gate.setState(bot.state?.() ?? {});
  if (typeof bot.onTick === 'function') {
    bot.onTick((s) => { gate.setState(s); auditor.tick(s); });
  }

  const agent = new Agent({ name, role, bot, gate, perception, brain, kb, session, guard, tools, rules, log });

  return {
    bot, gate, perception, auditor, brain, guard, kb, session, agent, tools,
    report() {
      return {
        agent: name,
        fairness: gate.summary(),
        perception: { visible: perception.visible.size, xrayAttempts: perception.xrayAttempts, scans: perception.scans },
        physics: auditor.report(),
        noise: guard.counts(),
        brain: brain ? { state: brain.state, calls: brain.calls, retries: brain.retries, outages: brain.outages.length } : 'нет LLM (только intents-слой)',
      };
    },
  };
}

function CORE_WITH(extraNames) { return undefined; } // резерв: профили могут сужать набор инструментов
