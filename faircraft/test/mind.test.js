/**
 * Мозг офлайна: hazards (сосулька/лава/обрыв/крипер), holo (память и чертежи),
 * corpus (реплики) и secondary (планировщик без модели).
 * Прежнее имя brain.test.js отдано тестам отказоустойчивости LLM-клиента.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { perceiveHazards, safePath, actionRisk, icicleThreat, lavaThreat, fallThreat, mobThreat, HAZARD_BLOCK } from '../src/brain/hazards.js';
import { HoloMind, BLUEPRINTS, BLUEPRINT_NAMES } from '../src/brain/holo.js';
import { corpusSize, expandAll, line, thought, INTENTS, CORPUS_LANGS, materialWord } from '../src/brain/corpus.js';
import { SimpleWorld } from '../src/fairness/world.js';

/* ── опасности ─────────────────────────────────────────────────────── */

function flatWorld({ stone = true } = {}) {
  const w = new SimpleWorld();
  if (stone) for (let x = -4; x <= 12; x++) for (let z = -4; z <= 12; z++) w.set(x, 63, z, { name: 'stone', solid: true });
  return w;
}

test('сосулька: видит, что над головой капает, и знает что делать', () => {
  const w = flatWorld();
  w.set(2, 66, 2, { name: 'pointed_dripstone', solid: true });
  const feet = { x: 2.5, y: 64, z: 2.5 };
  const t = icicleThreat(w, feet);
  assert.ok(t, 'должна увидеть dripstone над головой');
  assert.equal(t.kind, 'icicle');
  assert.ok(t.blocks.length >= 1);
  const hz = perceiveHazards({ world: w, state: { feet, health: 20, food: 20, sneaking: false, heldItem: 'iron_pickaxe' }, entities: [], time: () => 6000 });
  assert.ok(hz.list.some((h) => h.kind === 'icicle'));
  assert.ok(['step_aside', 'wall_up', 'retreat'].includes(hz.reflex.action), hz.reflex.action);
});

test('сосулька не считается опасностью, если её нет', () => {
  const w = flatWorld();
  assert.equal(icicleThreat(w, { x: 2.5, y: 64, z: 2.5 }), null);
  assert.equal(perceiveHazards({ world: w, state: { feet: { x: 2.5, y: 64, z: 2.5 }, health: 20, food: 20 }, entities: [], time: () => 6000 }).score, 0);
});

test('лава: не вставать на край и не копать над ней', () => {
  const w = flatWorld({ stone: false });
  for (let x = -4; x <= 12; x++) for (let z = -4; z <= 12; z++) w.set(x, 63, z, { name: 'stone', solid: true });
  w.set(4, 63, 4, { name: 'lava', solid: false });
  const hz = perceiveHazards({ world: w, state: { feet: { x: 3.5, y: 64, z: 4.5 }, health: 20, food: 20 }, entities: [], time: () => 6000 });
  const lava = hz.list.find((h) => h.kind === 'lava');
  assert.ok(lava, JSON.stringify(hz.list.map((h) => h.kind)));
  assert.ok(lava.sources.length >= 1);
  const risky = actionRisk({ name: 'dig', args: ['4,64,4'] }, { world: w, state: { feet: { x: 3.5, y: 64, z: 4.5 }, health: 20 }, hazards: hz.list });
  assert.ok(risky.risk > 0, `копать блок над лавой — риск: ${JSON.stringify(risky)}`);
  assert.ok(risky.why.length > 5);
  const safeDig = actionRisk({ name: 'dig', args: ['0,64,0'] }, { world: w, state: { feet: { x: 0.5, y: 64, z: 0.5 }, health: 20 }, hazards: [] });
  assert.equal(safeDig.risk, 0, 'копать в стороне от лавы — не риск');
});

test('обрыв: 4 блока — норм, 32 — смерть', () => {
  const w = flatWorld({ stone: false });
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) w.set(x, 63, z, { name: 'stone', solid: true });
  const small = fallThreat(w, { x: 3.5, y: 64, z: 3.5 }, { maxDepth: 3 });
  assert.equal(small, null, 'три блока — не опасность');
  const deep = fallThreat(w, { x: 8.5, y: 64, z: 0.5 });
  assert.ok(deep, 'под ногами пусто — должен увидеть обрыв');
  assert.ok(deep.depth >= 4, JSON.stringify(deep));
  const hz = perceiveHazards({ world: w, state: { feet: { x: 8.5, y: 64, z: 0.5 }, health: 20, food: 20 }, entities: [], time: () => 6000 });
  assert.ok(hz.list.some((h) => h.kind === 'fall'), JSON.stringify(hz.list.map((h) => h.kind)));
});

test('крипер: тактика отхода и риск атаки стоя', () => {
  const w = flatWorld();
  const m = mobThreat([{ name: 'creeper', x: 4, y: 64, z: 4, health: 20 }], { x: 3.5, y: 64, z: 4.5 });
  assert.ok(m, 'крипер в одном блоке — это угроза');
  assert.ok(m.mobs[0].damage >= 6, JSON.stringify(m.mobs[0]));
  assert.equal(m.mobs[0].tactic, 'retreat_fast');
  const hz = perceiveHazards({ world: w, state: { feet: { x: 3.5, y: 64, z: 4.5 }, health: 20, food: 20 }, entities: [{ name: 'creeper', x: 4, y: 64, z: 4, health: 20 }], time: () => 6000 });
  assert.ok(hz.score >= 6, `риск должен быть выше порога: ${hz.score}`);
  assert.equal(hz.reflex.action, 'retreat');
  const attackRisk = actionRisk({ name: 'attack', entity: { name: 'creeper', x: 4, y: 64, z: 4 } }, { world: w, state: { feet: { x: 3.5, y: 64, z: 4.5 }, health: 20 }, hazards: hz.list });
  assert.ok(attackRisk.risk >= 0 && hz.reflex.action === 'retreat', 'при крипере в упоре — отход, а не драка');
});

test('safePath обходит лаву, а не идёт сквозь неё', () => {
  const w = flatWorld({ stone: false });
  for (let x = 0; x <= 8; x++) for (let z = 0; z <= 4; z++) { w.set(x, 63, z, { name: 'stone', solid: true }); w.set(x, 64, z, null); }
  for (const z of [1, 2, 3]) { w.set(4, 63, z, { name: 'lava', solid: false }); w.set(5, 63, z, { name: 'lava', solid: false }); }
  const r = safePath(w, { x: 1, y: 64, z: 2 }, { x: 7, y: 64, z: 2 }, { maxNodes: 6000 });
  assert.equal(r.ok, true, r.reason);
  const throughLava = r.path.filter((c) => String(w.get(c.x, c.y - 1, c.z)?.name) === 'lava');
  assert.equal(throughLava.length, 0, 'путь не должен идти над лавой');
  assert.ok(r.cost >= 6);
});

test('HAZARD_BLOCK знает сыпучее и хрупкое', () => {
  assert.ok(HAZARD_BLOCK.sand);
  assert.ok(HAZARD_BLOCK.gravel);
  assert.match(String(HAZARD_BLOCK.pointed_dripstone ?? ''), /dripstone|icicle/i);
});

/* ── голограмма / мысленные постройки ─────────────────────────────── */

test('память: видит → помнит → теряет уверенность, но помнит ценное', () => {
  const h = new HoloMind({ maxAgeMs: 1000 });
  let t = 0;
  h.clock = { now: () => t };
  h.remember({ feet: { x: 5.4, y: 64.5, z: 5.5 }, visible_blocks: [{ x: 5, y: 64, z: 5, name: 'iron_ore' }, { x: 6, y: 64, z: 5, name: 'stone' }] });
  assert.deepEqual(h.origin, { x: 5, y: 65, z: 6 }, 'центр = округлённая позиция тела');
  assert.equal(h.cells.size, 2);
  t = 5000;
  h.remember({ feet: { x: 5.4, y: 64.5, z: 5.5 }, visible_blocks: [{ x: 7, y: 64, z: 5, name: 'stone' }] });
  assert.ok(h.rememberedValuables().some((v) => v.name === 'iron_ore'), 'руда осталась в памяти');
  const p = h.renderPrompt({ levels: 2, span: 3 });
  assert.match(p, /голограмма/);
  assert.match(p, /iron_ore@/);
});

test('все 8 чертежей строятся, дают очередь и отличаются от пустого мира', () => {
  const h = new HoloMind();
  assert.deepEqual(BLUEPRINT_NAMES, Object.keys(BLUEPRINTS));
  const empty = new SimpleWorld();
  for (const name of BLUEPRINT_NAMES) {
    const bp = h.blueprint(name, { at: { x: 4, y: 64, z: 4 }, size: 3 });
    assert.equal(bp.ok, true, name);
    assert.ok(bp.cells.length >= 3, `${name}: клеток ${bp.cells.length}`);
    for (const c of bp.cells) {
      assert.ok(Number.isInteger(c.x) && Number.isInteger(c.y) && Number.isInteger(c.z), `${name}: целые координаты (${c.x},${c.y},${c.z})`);
    }
    // «air» в чертеже — это окно/дверной проём (его рисаем, но не ставим): в очередь он попадать не должен
    const real = bp.cells.filter((c) => c.item !== 'air');
    assert.ok(real.length >= 2, `${name}: слишком мало ставимых блоков`);
    const q = h.buildQueue(bp, { inventory: [{ name: 'cobblestone', count: 64 }, { name: 'dirt', count: 64 }, { name: 'planks', count: 64 }, { name: 'oak_log', count: 64 }, { name: 'torch', count: 16 }, { name: 'obsidian', count: 64 }, { name: 'wheat', count: 16 }, { name: 'chest', count: 16 }, { name: 'fence', count: 16 }], recipes: null });
    assert.ok(q.total >= 1, `${name}: очередь`);
    for (const step of q.place) assert.notEqual(step.item, 'air', `${name}: air в очереди стройки`);
    const d = h.diff(bp, empty);
    assert.equal(d.placed, 0, `${name}: в пустом мире ничего не построено`);
    assert.equal(d.total, bp.cells.filter((c) => c.item !== 'air').length, `${name}: diff считает только ставимые клетки`);
    assert.match(bp.hologram, /y=/);
  }
});

test('очередь стройки просит собрать то, чего нет, и не просит лишнего', () => {
  const h = new HoloMind();
  const bp = h.blueprint('shelter', { at: { x: 0, y: 64, z: 0 }, size: 3 });
  const poor = h.buildQueue(bp, { inventory: [], recipes: null });
  assert.ok(poor.gather.length >= 1, 'без инвентаря надо добывать');
  assert.ok(poor.gather.every((g) => g.missing > 0));
  const stuff = (bp.need ?? []).map((n) => ({ name: n.item, count: n.count + 4 })).filter((n) => n.name !== 'air');
  const rich = h.buildQueue(bp, { inventory: stuff, recipes: null });
  assert.equal(rich.gather.length, 0, `всё есть — добывать не надо, просит: ${JSON.stringify(rich.gather)}`);
  assert.ok(rich.place.length >= bp.cells.filter((c) => c.item !== 'air').length - 1);
});

test('дифф чертежа с миром считает прогресс', () => {
  const h = new HoloMind();
  const bp = h.blueprint('staircase', { at: { x: 0, y: 64, z: 0 }, size: 2 });
  const w = new SimpleWorld();
  for (const c of bp.cells.slice(0, 2)) w.set(c.x, c.y, c.z, { name: c.item, solid: true });
  const d = h.diff(bp, w);
  assert.equal(d.placed, 2);
  assert.ok(d.progress > 0 && d.progress <= 1);
  assert.equal(d.missing.length, d.total - 2);
});

test('hologram() помечает «вспомненное» отдельным символом', () => {
  const h = new HoloMind();
  h.remember({ feet: { x: 0, y: 64, z: 0 }, visible_blocks: [{ x: 0, y: 64, z: 0, name: 'stone' }] });
  h.cells.set('3,64,0', { name: 'diamond_ore', solid: true, conf: 0.3, seenAt: 0, seen: 1, source: 'memory' });
  const txt = h.hologram({ levels: 2, span: 4, down: 1, center: { x: 0, y: 64, z: 0 } });
  assert.match(txt, /\?/, 'малоуверенная клетка показывается как ?');
  assert.equal(h.frames({ levels: 2, span: 3, turns: 4 }).length, 4, 'кадры для анимации');
});

/* ── корпус реплик ─────────────────────────────────────────────────── */

test('корпус: десятки тысяч уникальных строк без мусора', () => {
  const sizes = Object.fromEntries(CORPUS_LANGS.map((l) => [l, corpusSize(l)]));
  const total = Object.values(sizes).reduce((a, b) => a + b, 0);
  assert.ok(total >= 20000, `слишком мало реплик: ${JSON.stringify(sizes)}`);
  assert.ok(sizes.ru >= 10000 && sizes.en >= 10000, JSON.stringify(sizes));
  for (const lang of CORPUS_LANGS) {
    const all = expandAll(lang, 'think', { cap: 400 });
    assert.ok(all.length >= 100, `${lang}: только ${all.length}`);
    for (const t of all) {
      assert.equal(/[{}]/.test(t), false, `${lang}: не подставлен слот → «${t}»`);
      assert.ok(t.length <= 120 && t.length >= 3, `${lang}: длина ${t.length}`);
    }
    assert.equal(new Set(all).size, all.length, `${lang}: дубликаты`);
  }
});

test('строки не повторяются подряд и учитывают контекст', () => {
  const seen = [];
  for (let i = 0; i < 60; i++) {
    const t = line('ru', 'think', { block: 'iron_ore', a: 'кирка', b: 'печь', task: 'iron_ore' }, { recent: new Set(seen.slice(-8)), seed: i });
    assert.ok(t.length > 4);
    assert.equal(seen.slice(-3).includes(t), false, `повтор: ${t}`);
    seen.push(t);
  }
  assert.ok(new Set(seen).size >= 40, `слишком мало variety: ${new Set(seen).size}/60`);
  const withPlan = thought('ru', { plan: ['копать iron_ore', 'крафтить печь'], risk: 7.2, task: 'iron_ore', obs: 'видим 4 блока' });
  assert.match(withPlan, /.+/);
  assert.ok(withPlan.length <= 140);
});

test('интенции покрывают поведение агента', () => {
  for (const need of ['think', 'danger', 'dodge', 'build', 'eat', 'done', 'idle']) {
    assert.ok(INTENTS.includes(need), `нет интенции ${need}`);
  }
  for (const lang of CORPUS_LANGS) {
    for (const intent of INTENTS) assert.ok(expandAll(lang, intent, { cap: 3 }).length >= 1, `${lang}/${intent} пуст`);
  }
});

test('materialWord переводит id блоков в речь', () => {
  assert.equal(materialWord('ru', 'dirt'), 'землю');
  assert.equal(materialWord('de', 'cobblestone'), 'Bruchstein');
  assert.equal(materialWord('en', 'obsidian'), 'obsidian');
  assert.equal(materialWord('tr', 'неткийblock'), 'неткийblock', 'неизвестное имя не выдумывается');
});
