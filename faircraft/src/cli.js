#!/usr/bin/env node
/**
 * faircraft CLI
 *
 *   node src/cli.js --demo                 ← без сервера: показывает, как гейт режет читы
 *   node src/cli.js --host localhost --port 55916 --username andy --goal "добыть 8 iron_ore"
 *   node src/cli.js --crew roles/crew.json --host 127.0.0.1
 *   node src/cli.js --audit-only --demo    ← только отчёт
 */

import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, def = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : (args.includes(`--${name}`) ? true : def);
};

async function demo() {
  const { SimpleWorld } = await import('./fairness/world.js');
  const { FakeClock, createFakeBot } = await import('./body/fake.js');
  const { createStack } = await import('./index.js');

  const world = new SimpleWorld();
  for (let x = -3; x <= 9; x++) for (let z = -3; z <= 3; z++) world.set(x, 0, z, { name: 'stone', solid: true });
  // плита-потолок: под ней нельзя встать, можно только красться
  for (let x = 0; x <= 3; x++) world.set(x, 2, 0, { name: 'oak_slab', solid: true, h: 0.5, y0: 0.5 });
  for (const [x, z] of [[1, 0], [2, 0], [3, 0]]) world.set(x, 1, z, { name: 'coal_ore', solid: true });
  world.set(7, 1, 0, { name: 'diamond_ore', solid: true });   // за пределом рича
  world.set(4, 1, 0, { name: 'bedrock', solid: true });       // не ломается

  const clock = new FakeClock(0);
  const bot = createFakeBot({ world, feet: { x: 0.5, y: 1, z: 0.5 }, clock, heldItem: 'iron_pickaxe' });
  const transport = async ({ messages }) => {
    const last = JSON.stringify(messages.at(-1) ?? {});
    if (last.includes('diamond_ore') && !last.includes('подойти ближе')) return { text: '!dig 7,1,0' };
    if (last.includes('отказ')) return { text: '!crouch on\n!dig 2,1,0\n!status' };
    return { text: '!dig 2,1,0' };
  };

  const s = createStack({ world, bot, transport, dir: '.faircraft/demo', brainOptions: { sleep: async (ms) => clock.advance(ms), random: () => 0 }, log: () => {} });

  console.log('— сценарий: агент пытается копать далеко, под плитой и bedrock —');
  const r = await s.agent.runGoal('добыть 3 coal_ore и алмаз', { maxIterations: 6 });
  for (const h of r.history) console.log('  ' + h.line);
  console.log('\n— отчёт —');
  console.log(JSON.stringify(s.report(), null, 2));
  return s;
}

async function real() {
  const { connectMineflayer, attachFairPlay, worldFromBot } = await import('./body/mineflayer.js');
  const { FairPlayGate } = await import('./fairness/gate.js');
  const { Perception } = await import('./fairness/perception.js');
  const { MotionAuditor } = await import('./fairness/physics.js');
  const { LogGate } = await import('./brain/guard.js');
  const { createStack } = await import('./index.js');
  const { openaiTransport } = await import('./brain/transports.js');

  const bot = await connectMineflayer({
    host: opt('host', 'localhost'),
    port: Number(opt('port', 25565)),
    username: opt('username', 'faircraft'),
    auth: opt('auth', 'offline'),
    version: opt('version', undefined),
    mods: String(opt('mods', 'pathfinder')).split(','),
  });
  let toVec = null;
  try { const m = await import('vec3'); const V = m.default ?? m; toVec = (x, y, z) => new V(x, y, z); } catch { /* plain objects usually enough */ }

  const now = () => bot.clock?.time ?? Date.now();
  const world = worldFromBot(bot, { toVec });
  const guard = new LogGate({ now });
  guard.attachChat((text) => bot._rawChat?.(text));
  const gate = new FairPlayGate({ world, now, log: (m) => guard.once('gate', m), policy: { blockSlashCommands: !args.includes('--allow-commands') } });
  const perception = new Perception({ world });
  const auditor = new MotionAuditor({ world, now, log: (m) => guard.once('physics', m) });

  bot._rawChat = typeof bot.chat === 'function' ? bot.chat.bind(bot) : null;
  attachFairPlay(bot, { gate, perception, auditor, guard, toVec });

  const transport = openaiTransport({
    baseUrl: opt('baseUrl', process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1'),
    model: opt('model', process.env.LLM_MODEL ?? 'gpt-4o-mini'),
    apiKey: opt('key', process.env.OPENAI_API_KEY),
  });
  const role = opt('role') ? JSON.parse(readFileSync(opt('role'), 'utf8')) : null;
  const s = createStack({ world, bot, transport, role, name: opt('username', 'faircraft'), dir: opt('dir', '.faircraft'), gate, perception, auditor, guard, brainOptions: { now } });

  await new Promise((resolve) => (bot.game?.lastStartup?.logs ? resolve() : bot.once('spawn', resolve)));
  if (opt('goal')) {
    const r = await s.agent.runGoal(opt('goal'), { maxIterations: Number(opt('maxSteps', 12)) });
    console.log(r.history.map((h) => '  ' + h.line).join('\n'));
  }
  if (opt('listen')) {
    bot.on('chat', (username, message) => { if (username !== bot.username) void s.agent.handle(`${username}: ${message}`); });
    console.log('слушаю чат… ctrl+c');
    return s;
  }
  console.log(JSON.stringify(s.report(), null, 2));
  if (!opt('keep')) bot.quit();
  return s;
}

const onlyAudit = args.includes('--audit-only');
if (args.includes('--demo')) {
  const s = await demo();
  if (!onlyAudit) console.log('\nDemo ok. Реальный сервер: node src/cli.js --host localhost --port 55916 --goal "добыть 8 iron_ore"');
} else if (args.includes('--host')) {
  await real();
} else {
  console.log('usage: node src/cli.js --demo | --host <server> [--port 25565 --username andy --goal "добыть 3 cobblestone" --model gpt-4o-mini]');
}
