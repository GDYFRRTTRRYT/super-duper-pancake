#!/usr/bin/env node
/**
 * faircraft CLI
 *
 *   node src/cli.js --demo                 ← без сервера: показывает, как гейт режет читы
 *   node src/cli.js --host localhost --port 55916 --username andy --goal "добыть 8 iron_ore"
 *   node src/cli.js --crew roles/crew.json --host 127.0.0.1
 *   node src/cli.js --audit-only --demo    ← только отчёт
 *
 *   Знания (сервер не нужен, модель не дёргается, ответ мгновенный):
 *   node src/cli.js --recipes diamond_pickaxe   ← рецепт и техдерево для версии
 *   node src/cli.js --plan iron_pickaxe         ← что добыть/скрафтить из инвентаря
 *   node src/cli.js --guide diamond             ← офлайн-туториал по теме
 *   node src/cli.js --knowledge                 ← сколько рецептов/туториалов и какая версия
 *   node src/cli.js --search "как найти древний обломок"  ← туториалы в интернете
 *
 *   Версия и скорость:
 *   --version 1.8.9 | 1.21.6 | 26.1 | latest  ← правила и рецепты берутся из датасета версии
 *   --no-stream --no-cache                    ← если нужно сравнить «как было медленно»
 */

import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, def = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : (args.includes(`--${name}`) ? true : def);
};

async function knowledgeMode() {
  const { createKnowledge } = await import('./index.js');
  const version = opt('version', 'latest');
  const k = createKnowledge({ version, search: opt('search') ? undefined : false });
  const item = typeof opt('recipes') === 'string' ? opt('recipes') : (typeof opt('plan') === 'string' ? opt('plan') : null);

  if (opt('knowledge')) {
    console.log(JSON.stringify({
      requested: k.version.requested,
      resolved: k.version.resolved,
      protocol: k.version.protocol,
      declaredInList: k.version.declared,
      newerThanDataset: Boolean(k.version.newerThanDataset),
      minecraftData: k.version.minecraftDataVersion,
      versionsDeclared: k.version.availableVersions?.length ?? 0,
      versionsWithData: k.version.versionsWithData?.length ?? 0,
      newestWithData: k.version.newestWithData,
      note: k.version.versionsNote,
      reach: k.rules.reach,
      recipes: k.recipes.stats(),
      tutorials: k.tutorials.stats(),
    }, null, 2));
    return;
  }
  if (item) {
    console.log(`версия ${k.version.requested} → данные ${k.version.resolved}${k.version.versionsNote ? ` (${k.version.versionsNote})` : ''}`);
    console.log(k.recipes.explain(item, []));
    const gap = k.recipes.missing(item, []);
    if (gap.ok) console.log('\nне хватает:', gap.miss.map((m) => `${m.name}×${m.short}`).join(', ') || 'ничего, можно крафтить');
    else console.log('\n' + gap.reason);
    return;
  }
  if (typeof opt('guide') === 'string') {
    const g = k.tutorials.byId(opt('guide')) ?? k.tutorials.for(opt('guide'), 1)[0];
    if (!g) return console.log(`нет темы «${opt('guide')}». Есть: ${k.tutorials.topics().join(', ')}`);
    console.log(`${g.title}\n${g.steps.map((x, i) => `${i + 1}. ${x}`).join('\n')}\n\nПравила: ${g.rules.join('; ')}`);
    return;
  }
  if (typeof opt('search') === 'string') {
    const r = await k.search.search(opt('search'), { kind: 'tutorial' });
    if (!r.ok) return console.log(`поиск недоступен: ${r.reason}`);
    console.log(`${r.notice}\n`);
    for (const [i, x] of r.results.entries()) console.log(`${i + 1}. ${x.title}\n   ${x.url}\n   ${x.snippet ?? ''}`);
    return;
  }
  console.log('топик-пример: ' + k.recipes.list().filter((n) => n.includes('pickaxe')).slice(0, 8).join(', '));
}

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

  const s = createStack({
    world, bot, transport, dir: '.faircraft/demo',
    version: opt('version', '1.21.6'),
    language: opt('language', process.env.FAIRCRAFT_LANGUAGE ?? 'ru'),
    tts: args.includes('--no-voice') ? { enabled: false } : { engine: opt('tts-engine', 'none'), voiceDir: opt('voice-dir', 'voices') },
    stream: false, // демо-транспорт не стримит
    brainOptions: { sleep: async (ms) => clock.advance(ms), random: () => 0 },
    log: () => {},
  });

  console.log('— сценарий: агент пытается копать далеко, под плитой и bedrock —');
  const r = await s.agent.runGoal('добыть 3 coal_ore и алмаз', { maxIterations: 6 });
  for (const h of r.history) console.log('  ' + h.line);
  console.log('\n— отчёт —');
  console.log(JSON.stringify(s.report(), null, 2));
  console.log('\nязык: ' + s.report().voice.language + ' (' + s.report().voice.languageName + ') · озвучка: ' + (s.report().voice.tts.engine ?? 'нет') + (s.report().voice.tts.library ? ', клипов: ' + s.report().voice.tts.library : ''));
  console.log('знания: ' + JSON.stringify(s.knowledge.recipes.stats()));
  console.log('туториалов: ' + s.knowledge.tutorials.stats().guides + ' | поиск: ' + (s.knowledge.search ? 'включён' : 'выключен'));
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
  const { createKnowledge } = await import('./index.js');
  const knowledge = createKnowledge({ version: opt('version', 'latest'), log: () => {} });
  if (knowledge.version.versionsNote) console.log(`[версия] ${knowledge.version.versionsNote}`);
  const rules = knowledge.rules;
  const guard = new LogGate({ now });
  guard.attachChat((text) => bot._rawChat?.(text));
  const gate = new FairPlayGate({ world, rules, now, log: (m) => guard.once('gate', m), policy: { blockSlashCommands: !args.includes('--allow-commands') } });
  const perception = new Perception({ world, rules });
  const auditor = new MotionAuditor({ world, rules, now, log: (m) => guard.once('physics', m) });

  bot._rawChat = typeof bot.chat === 'function' ? bot.chat.bind(bot) : null;
  attachFairPlay(bot, { gate, perception, auditor, guard, toVec });

  const transport = openaiTransport({
    baseUrl: opt('baseUrl', process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1'),
    model: opt('model', process.env.LLM_MODEL ?? 'gpt-4o-mini'),
    apiKey: opt('key', process.env.OPENAI_API_KEY),
    maxTokens: Number(opt('maxTokens', 700)),
    stream: !args.includes('--no-stream'),
  });
  const role = opt('role') ? JSON.parse(readFileSync(opt('role'), 'utf8')) : null;
  const secondary = {};
  if (args.includes('--secondary-off')) secondary.enabled = false;
  if (typeof opt('secondary-model') === 'string') secondary.model = opt('secondary-model');
  if (typeof opt('secondary-base') === 'string') secondary.baseUrl = opt('secondary-base');
  if (typeof opt('secondary-key') === 'string') secondary.apiKey = opt('secondary-key');
  if (opt('secondary-steps')) secondary.maxSteps = Number(opt('secondary-steps'));
  if (args.includes('--no-yield')) secondary.yieldOnRecovery = false;

  const { MOVEMENT } = await import('./autonomy.js');
  const policy = {};
  if (args.includes('--autonomy-off')) policy.autonomyMovements = MOVEMENT.OFF;
  if (typeof opt('movements') === 'string') policy.autonomyMovements = opt('movements');
  if (opt('approach-limit')) policy.approachLimit = Number(opt('approach-limit'));
  if (args.includes('--no-automine')) policy.autoMine = false;
  if (args.includes('--allow-model-movement')) policy.modelMovement = true;

  const s = createStack({
    world, bot, transport, role, rules, knowledge, policy,
    language: opt('language', process.env.FAIRCRAFT_LANGUAGE ?? 'ru'),
    tts: args.includes('--no-voice') ? { enabled: false }
      : { engine: opt('tts-engine', 'auto'), speakModel: typeof opt('speak-model') === 'string' ? opt('speak-model') : null, voiceDir: opt('voice-dir', 'voices') },
    name: opt('username', 'faircraft'), dir: opt('dir', '.faircraft'),
    gate, perception, auditor, guard,
    fast: !args.includes('--no-cache'),
    stream: !args.includes('--no-stream'),
    offlinePolicy: typeof opt('offline') === 'string' ? opt('offline') : 'secondary',
    offlineGraceMs: Number(opt('offline-grace', 60000)) || 60000,
    secondary,
    brainOptions: { now },
  });

  await new Promise((resolve) => (bot.game?.lastStartup?.logs ? resolve() : bot.once('spawn', resolve)));
  if (opt('goal')) {
    const t0 = Date.now();
    const r = await s.agent.runGoal(opt('goal'), { maxIterations: Number(opt('maxSteps', 12)) });
    console.log(r.history.map((h) => '  ' + h.line).join('\n'));
    console.log(`цель за ${((Date.now() - t0) / 1000).toFixed(1)} с | скорость модели: ${JSON.stringify(s.brain?.speed?.() ?? {})}`);
    console.log(`офлайн: политика ${opt('offline', 'secondary')} | вторичный ИИ: ${JSON.stringify(s.secondary?.report() ?? 'выключен')}`);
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
if (opt('recipes') || opt('plan') || opt('knowledge') || opt('guide') || opt('search')) {
  await knowledgeMode();
} else if (args.includes('--demo')) {
  const s = await demo();
  if (!onlyAudit) console.log('\nDemo ok. Реальный сервер: node src/cli.js --host localhost --port 55916 --goal "добыть 8 iron_ore"');
} else if (args.includes('--host')) {
  await real();
} else {
  console.log('usage: node src/cli.js --demo | --host <server> [--port 25565 --username andy --goal "добыть 3 cobblestone" --model gpt-4o-mini --version 1.21.6]');
  console.log('       node src/cli.js --recipes diamond_pickaxe | --plan iron_pickaxe | --guide diamond | --search "<запрос>" | --knowledge');
  console.log('       язык/озвучка: --language ru|en|de|uk|tr | --tts-engine auto|openai|edge|system|none | --speak-model openai/tts-1/echo | --no-voice | --voice-dir voices');
  console.log('       реплики: npm run voices:make (синтез) · npm run voices:import (чужие файлы из voices/inbox/) · npm run voices:list');
  console.log('       офлайн: --offline secondary|idle|fallback | --secondary-off | --secondary-model qwen2.5-coder:7b --secondary-base http://127.0.0.1:11434/v1');
  console.log('       автономия: --autonomy-off | --movements visible-only|free | --approach-limit 24 | --no-automine | --allow-model-movement');
}
