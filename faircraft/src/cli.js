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

/** срез мира + опасности: «покажи, что ты видишь и чего боишься» — без модели вообще */
function smThreshold() { return 6; }

async function senseMode() {
  const { createStack } = await import('./index.js');
  const { createFakeBot, FakeClock } = await import('./body/fake.js');
  const { SimpleWorld } = await import('./fairness/world.js');
  const { perceiveHazards, safePath } = await import('./brain/hazards.js');
  const { label: L } = await import('./help/labels.js');
  const lang = String(opt('lang', opt('language', 'ru')));
  const world = new SimpleWorld();
  for (let x = -2; x <= 9; x++) for (let z = -2; z <= 9; z++) world.set(x, 63, z, { name: 'stone', solid: true });
  world.set(4, 64, 2, { name: 'iron_ore', solid: true });
  world.set(6, 64, 2, { name: 'diamond_ore', solid: true });
  world.set(1, 66, 1, { name: 'pointed_dripstone', solid: true });   // в стороне: не грозит
  world.set(2, 66, 2, { name: 'dripstone_block', solid: true });     // НАД ГОЛОВОЙ — сосулька
  world.set(2, 67, 2, { name: 'pointed_dripstone', solid: true });
  world.set(5, 63, 2, { name: 'lava', solid: false });               // по курсу движения
  world.set(6, 63, 2, { name: 'lava', solid: false });
  for (let z = -2; z <= 9; z++) for (const x of [7, 8]) world.set(x, 63, z, null); // обрыв
  const bot = createFakeBot({ world, feet: { x: 2.5, y: 64, z: 2.5 }, heldItem: 'iron_pickaxe', inventory: [{ name: 'dirt', count: 32 }, { name: 'torch', count: 4 }], clock: new FakeClock(0) });
  bot.entities = [{ name: 'creeper', x: 3, y: 64, z: 3, health: 20 }];
  const s = createStack({ world, bot, version: opt('version', '1.21.6'), language: opt('language', 'ru'), transport: async () => { throw new Error('нет сети (режим справки)'); }, search: false, log: () => {} });
  const obs = await s.agent.observe();
  if (opt('holo')) {
    console.log(L(lang, 'holo_cells', { n: s.holo.cells.size, c: JSON.stringify(s.holo.origin) }));
    console.log(s.holo.renderPrompt({ levels: 3, span: 7 }));
    console.log('\nочередь стройки (чертеж shelter):');
    const bp = s.holo.blueprint('shelter', { at: obs.feet, size: 3 });
    const q = s.holo.buildQueue(bp, { inventory: bot.inventoryList(), recipes: s.knowledge.recipes });
    console.log('  ' + L(lang, 'queue_line', { n: q.total, g: q.gather.map((g) => `${g.item}×${g.missing}`).join(', ') || L(lang, 'nothing'), p: q.place.length }));
  }
  if (opt('hazards')) {
    const hz = perceiveHazards({ world, state: bot.state(), entities: bot.entities, time: () => 19000, inventory: bot.inventoryList(), dimension: 'overworld', lang });
    console.log(`${L(lang, 'risk')} ${hz.score.toFixed(1)} (${L(lang, 'threshold')} ${smThreshold()}) · ${L(lang, 'worst')}: ${hz.worst?.kind ?? '—'}`);
    console.log(`${L(lang, 'reflex')} ${hz.reflex.action} ${JSON.stringify(hz.reflex.args)} — ${hz.reflex.why}`);
    for (const h of hz.list) console.log(`  · ${h.kind.padEnd(14)} ${h.advice}`);
    const path = safePath(world, { x: 2, y: 64, z: 2 }, { x: 8, y: 64, z: 2 }, { hazards: hz.list, maxNodes: 6000 });
    console.log(`\npath 2,64,2 → 8,64,2 ${L(lang, 'safe_path', { n: path.path?.length ?? 0, c: path.cost ?? '—', v: path.visited ?? 0 })}${path.ok ? '' : ' · ' + path.reason}`);
    if (path.ok) console.log('  ' + path.path.map((c) => `${c.x},${c.z}`).join(' → '));
    const cut = (t, n = 34) => { const x = String(t ?? ''); return x.length <= n ? x : (x.slice(0, n).replace(/\s\S*$/, '') + '…'); };
    console.log('\n' + L(lang, 'allowed_reflexes') + ' ' + hz.list.map((h) => `${h.kind}: ${cut(h.tactic ?? h.advice)}`).join(', '));
  }
  return 0;
}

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

/**
 * Справка по конфигурации: где на сайте разработчика лежит ключ, готовый конфиг,
 * диагностика соединения и чтение самого сайта (устойчиво к кривой вёрстке).
 * Всё это работает БЕЗ сети и БЕЗ модели — это ответ на «я не понимаю, что вбить в конфиг».
 */
async function helpMode() {
  const lang = String(opt('lang', opt('language', 'ru')));
  const { PROVIDERS, findProviders, configFor } = await import('./help/providers.js');
  const { configGuide, whereCard, providerCount } = await import('./help/guide.js');
  const { triage } = await import('./help/triage.js');
  const { doctor, doctorText } = await import('./help/doctor.js');
  const { label: L } = await import('./help/labels.js');

  if (opt('providers')) {
    const q = typeof opt('providers') === 'string' ? opt('providers') : '';
    const list = q ? findProviders(q, 12) : PROVIDERS;
    console.log(L(lang, 'providers_count', { n: providerCount() }) + (q ? L(lang, 'by_query', { q, n: list.length }) : '') + '\n');
    for (const p of list) {
      console.log(`${p.id.padEnd(15)} ${p.kind.padEnd(11)} ${p.offline ? L(lang, 'no_key') : L(lang, 'needs_key')}  ${p.name}`);
      console.log(`  сайт     ${p.site}`);
      console.log(`  где ключ ${p.path}${p.keyPage ? `  (${p.keyPage})` : ''}`);
      console.log(`  baseUrl  ${p.baseUrl ?? '—'}${p.modelList ? `  · список моделей: ${p.modelList}` : ''}\n`);
    }
    if (!q) console.log(L(lang, 'next_steps'));
    return 0;
  }

  if (opt('where')) {
    const id = String(opt('where'));
    const card = whereCard(id, { lang });
    if (!card.ok) {
      console.log(`${card.error}: ${id}`);
      const near = findProviders(id, 6);
      if (near.length) console.log('возможно, ты имел в виду: ' + near.map((p) => `${p.id} (${p.name})`).join(', '));
      console.log('полный список: node src/cli.js --providers');
      return 1;
    }
    console.log(L(lang, 'where_title', { name: card.name }));
    console.log(`${L(lang, 'path')}: ${card.path}\n`);
    (card.steps ?? []).forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
    console.log(`\n  ${L(lang, 'key_page').padEnd(18)} ${card.keyPage ?? '—'}`);
    console.log(`  ${L(lang, 'base_url').padEnd(18)} ${card.baseUrl ?? '—'}`);
    console.log(`  ${L(lang, 'key_env').padEnd(18)} ${card.keyEnv ?? '—'}`);
    console.log(`  ${L(lang, 'compat').padEnd(18)} ${card.compatible ? L(lang, 'yes') : L(lang, 'no')} · ${L(lang, 'auth')}: ${card.auth ?? '—'}`);
    if (card.modelList) console.log(`  ${L(lang, 'model_list').padEnd(18)} ${(card.baseUrl ?? '').replace(/\/$/, '')}${card.modelList}`);
    if (card.verify) console.log(`  ${L(lang, 'verify').padEnd(18)} ${card.verify}`);
    if (card.pricing) console.log(`  ${L(lang, 'pricing').padEnd(18)} ${card.pricing}`);
    if (card.offline) console.log('  ' + L(lang, 'local_no_key'));
    if ((card.pitfalls ?? []).length) { console.log('\n  ' + L(lang, 'pitfalls') + ':'); for (const t of card.pitfalls) console.log('   ! ' + t); }
    console.log('\n' + L(lang, 'ready_profile', { id }));
    console.log(L(lang, 'check_cmd', { id }));
    return 0;
  }

  if (opt('config-show')) {
    const id = String(opt('config-show'));
    const cfg = configFor(id, { model: typeof opt('model') === 'string' ? opt('model') : undefined, name: String(opt('username', 'andy')), language: lang, key: typeof opt('key') === 'string' ? opt('key') : undefined });
    console.log(L(lang, 'profile_hint'));
    console.log(JSON.stringify(cfg, null, 2));
    return 0;
  }

  if (opt('doctor')) {
    const id = String(opt('doctor'));
    const known = PROVIDERS.some((p) => p.id === id.toLowerCase());
    const r = await doctor({
      provider: known ? id : null, baseUrl: known ? undefined : id,
      apiKey: typeof opt('key') === 'string' ? opt('key') : process.env.LLM_API_KEY,
      model: typeof opt('model') === 'string' ? opt('model') : undefined,
      lang, timeoutMs: Number(opt('timeout', 8000)) || 8000,
    });
    console.log(doctorText(r, { lang }));
    return r.ok ? 0 : 2;
  }

  if (opt('site')) {
    const url = String(opt('site'));
    if (opt('offline-help')) {
      console.log(L(lang, 'offline_help') + '\n');
      console.log(configGuide({ lang }).split('\n').filter((l) => /^\s*(### |faircraft|baseUrl|"apiKey")/.test(l)).slice(0, 60).join('\n'));
      const near = findProviders(url.replace(/^https?:\/\//, '').split('/')[0], 4);
      for (const p of near) console.log(`\n${p.name} → ${p.path}`);
      return 0;
    }
    const { readHelpSite, bundleForHost } = await import('./help/site.js');
    const r = await readHelpSite({
      url, query: String(opt('query', 'api key base url token endpoint model')),
      cacheDir: '.faircraft/help-cache',
      lang,
      bundle: (u) => bundleForHost(new URL(u).hostname.replace(/^www\./, ''), PROVIDERS, { lang }),
    });
    const via = { live: L(lang, 'site_live'), cache: L(lang, 'site_cache'), bundle: L(lang, 'site_bundle'), offline: L(lang, 'site_offline') }[r.via] ?? r.via;
    console.log(`${via} · ${r.url ?? url}${r.chars ? ` · ${L(lang, 'site_chars', { n: r.chars })}` : ''}${r.ageMs ? ` · ${L(lang, 'site_cached_age', { m: Math.round(r.ageMs / 60000) })}` : ''}`);
    for (const n of r.notes ?? []) console.log('  ! ' + n);
    if ((r.passages ?? []).length) {
      console.log('\n' + L(lang, 'found'));
      r.passages.forEach((p, i) => console.log(`  ${i + 1}. ${p.text}`));
    }
    const f = r.facts ?? {};
    if (f.baseUrls?.length) console.log('\n' + L(lang, 'f_base') + ': ' + f.baseUrls.slice(0, 4).join(', '));
    if (f.keyPages?.length) console.log(L(lang, 'f_keys') + ': ' + f.keyPages.slice(0, 4).join(', '));
    if (f.paths?.length) console.log(L(lang, 'f_paths') + ': ' + f.paths.slice(0, 8).join(', '));
    if (f.modelIds?.length) console.log(L(lang, 'f_models') + ': ' + f.modelIds.slice(0, 8).join(', '));
    if (r.confidence != null) console.log(`\n${L(lang, 'confidence')}: ${Math.round(r.confidence * 100)}%${r.confidence < 0.4 ? ' — ' + L(lang, 'low_conf') : ''}`);
    return r.ok ? 0 : 2;
  }

  if (opt('triage')) {
    const msg = String(opt('triage')) === '-' ? readFileSync(0, 'utf8') : String(opt('triage'));
    const r = triage(msg, { lang });
    if (!(r.matches ?? []).length) { console.log(r.hint ?? L(lang, 'not_recognized')); return 1; }
    console.log(`${L(lang, 'looks_like')}: ${r.matches.map((m) => m.id).join(', ')}${r.http ? ` (HTTP ${r.http})` : ''}\n`);
    for (const m of r.matches) {
      console.log(`✗ ${m.title}${m.who ? ` — ${m.who}` : ''}`);
      console.log(`  ${L(lang, 'why')}: ${m.why}`);
      console.log(`  ${L(lang, 'do')}: ` + m.do.join(' → '));
      if (m.evidence) console.log(`  ${L(lang, 'evidence')}: ` + m.evidence);
      console.log('');
    }
    console.log(L(lang, 'check_conn'));
    return 0;
  }

  if (opt('help-config')) {
    const guide = configGuide({ lang });
    if (opt('out')) {
      const file = String(opt('out'));
      const { writeFileSync } = await import('node:fs');
      writeFileSync(file, guide + '\n');
      console.log(L(lang, 'saved', { file, n: guide.length }));
      return 0;
    }
    console.log(guide);
    return 0;
  }
  return null;
}

const onlyAudit = args.includes('--audit-only');
if (opt('holo') || opt('hazards')) {
  process.exitCode = (await senseMode()) ?? 0;
} else if (opt('providers') || opt('where') || opt('config-show') || opt('doctor') || opt('site') || opt('triage') || opt('help-config')) {
  process.exitCode = (await helpMode()) ?? 0;
} else if (opt('recipes') || opt('plan') || opt('knowledge') || opt('guide') || opt('search')) {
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
  console.log('       конфиг модели: --providers [запрос] | --where <id> | --config-show <id> [--model m] [--key k] | --doctor <id|url> [--timeout 8000] | --triage "<текст ошибки>" | --help-config [--lang ru|en|de|uk|tr] [--out docs/HELP.md]');
  console.log('       сайт разработчика: --site <url> [--query "api key base url"] [--offline-help] [--no-network]  ·  кэш в .faircraft/help-cache');
  console.log('       интерфейс: npm run ui (браузер) | npm run ui:electron (окно Electron)');
  console.log('       голограмма/опасности: --holo (срез мира глазами агента) | --hazards (что опасно прямо сейчас)');
}
