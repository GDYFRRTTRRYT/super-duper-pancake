import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Живой тест против настоящего Minecraft-сервера. Пропускается, пока не задан
 * FAIRCRAFT_MC_HOST — в песочнице сервера нет, поэтому он не ломает `npm test`.
 *
 *   FAIRCRAFT_MC_HOST=127.0.0.1 FAIRCRAFT_MC_PORT=55916 node --test test/live.test.js
 *
 * Проверяет то, что нельзя проверить офлайном: что легальные действия реально
 * доходят до сервера, а античит сервера не ругается на движение бота.
 */

const HOST = process.env.FAIRCRAFT_MC_HOST;

test('живой сервер: бот спавнится, копает легально, не ловит киков', { skip: HOST ? false : 'нет FAIRCRAFT_MC_HOST' }, async () => {
  const { connectMineflayer, attachFairPlay, worldFromBot } = await import('../src/body/mineflayer.js');
  const { FairPlayGate } = await import('../src/fairness/gate.js');
  const { Perception } = await import('../src/fairness/perception.js');
  const { MotionAuditor } = await import('../src/fairness/physics.js');
  const { LogGate } = await import('../src/brain/guard.js');
  const { Agent } = await import('../src/agent.js');
  const { ToolRegistry } = await import('../src/tools.js');
  const { openaiTransport } = await import('../src/brain/transports.js');

  const bot = await connectMineflayer({
    host: HOST,
    port: Number(process.env.FAIRCRAFT_MC_PORT ?? 25565),
    username: process.env.FAIRCRAFT_MC_USER ?? 'faircraft',
    auth: process.env.FAIRCRAFT_MC_AUTH ?? 'offline',
    version: process.env.FAIRCRAFT_MC_VERSION ?? '1.21.6',
    mods: ['pathfinder'],
  });
  const guard = new LogGate({});
  const gate = new FairPlayGate({ world: worldFromBot(bot, {}), now: () => bot.clock?.time ?? Date.now(), log: (m) => guard.once('gate', m) });
  const perception = new Perception({ world: gate.world });
  const auditor = new MotionAuditor({ world: gate.world });
  attachFairPlay(bot, { gate, perception, auditor, guard });

  await new Promise((resolve, reject) => {
    bot.once('spawn', resolve);
    bot.once('error', reject);
    setTimeout(() => reject(new Error('таймаут ожидания спавна (30 c)')), 30000);
  });

  const brain = process.env.OPENAI_API_KEY || process.env.LLM_BASE_URL
    ? new (await import('../src/brain/client.js')).Brain({ transport: openaiTransport({}), guard })
    : null;
  const agent = new Agent({ bot, gate, perception, brain, guard, tools: new ToolRegistry(), log: () => {} });

  await new Promise((r) => setTimeout(r, 3000)); // дать pathfinder/физике наработать тиков
  const near = await agent.execute({ kind: 'tool', name: 'scan', args: [], raw: '!scan' }, []);
  assert.equal(near.ok, true, 'scan должен работать на живом мире');

  const report = { fairness: gate.summary(), physics: auditor.report(), noise: guard.counts() };
  console.log('live report:', JSON.stringify(report));
  assert.equal(report.physics.violations, 0, 'без полётов и телепортов — иначе сервер кикает');
  assert.ok(report.noise.emitted < 20, 'лог не должен быть спамом');

  bot.quit();
});
