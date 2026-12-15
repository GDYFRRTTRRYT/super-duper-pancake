import test from 'node:test';
import assert from 'node:assert/strict';

import { SimpleWorld } from '../src/fairness/world.js';
import { FairPlayGate } from '../src/fairness/gate.js';
import { Perception } from '../src/fairness/perception.js';
import { FakeClock } from '../src/body/fake.js';
import { minDigTicks } from '../src/fairness/rules.js';

const FEET = { x: 0.5, y: 1, z: 0.5 };

/** пол, стена, руда, плита-потолок — всё, что нужно для проверок геометрии */
function world({ slabs = false, wall = false, buried = false, bedrock = false, deep = false } = {}) {
  const w = new SimpleWorld();
  for (let x = -2; x <= 9; x++) for (let z = -2; z <= 2; z++) w.set(x, 0, z, { name: 'stone', solid: true });
  if (deep) for (let x = -2; x <= 9; x++) for (let z = -2; z <= 2; z++) w.set(x, -1, z, { name: 'deepslate_gold_ore', solid: true });

  w.set(3, 1, 0, { name: 'cobblestone', solid: true });
  w.set(6, 1, 0, { name: 'iron_ore', solid: true });
  w.set(6, 1, 1, { name: 'iron_ore', solid: true });
  if (slabs) for (let x = -1; x <= 3; x++) w.set(x, 2, 0, { name: 'oak_slab', solid: true, h: 0.5, y0: 0.5 });
  if (wall) { w.set(2, 1, 0, { name: 'stone', solid: true }); w.set(2, 2, 0, { name: 'stone', solid: true }); }
  if (buried) {
    const c = { name: 'stone', solid: true };
    for (const [dx, dy, dz] of [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]]) w.set(4 + dx, 1 + dy, 0 + dz, c);
    w.set(4, 1, 0, { name: 'diamond_ore', solid: true });
  }
  if (bedrock) w.set(1, 1, 0, { name: 'bedrock', solid: true });
  return w;
}

function gate(opts = {}) {
  const clock = new FakeClock(0);
  const w = world(opts);
  const perception = opts.perception ? new Perception({ world: w }) : null;
  const g = new FairPlayGate({ world: w, perception, now: clock.now, ...(opts.gate ?? {}) });
  g.setState({ feet: FEET, sneaking: Boolean(opts.sneaking), heldItem: opts.heldItem ?? null, onGround: true });
  return { g, w, clock, perception };
}

test('рич: 3 блока достать можно, 5.6 — уже чит', () => {
  const { g } = gate();
  const near = g.checkDig({ target: { x: 3, y: 1, z: 0 } });
  assert.equal(near.ok, true, near.reason);
  assert.ok(near.distance <= 4.5, `дистанция ${near.distance} должна быть в лимите`);

  const far = g.checkDig({ target: { x: 6, y: 1, z: 0 } });
  assert.equal(far.ok, false);
  assert.equal(far.code, 'out_of_reach');
  assert.equal(far.cheat, 'reach');
  assert.match(far.reason, /слишком далеко/);
  assert.match(far.fix, /подойд|выбери цель/);
  const nogate = new FairPlayGate({ world: world(), policy: { approachAllowed: false } });
  nogate.setState({ feet: FEET, sneaking: false });
  assert.match(nogate.checkDig({ target: { x: 6, y: 1, z: 0 } }).fix, /ходить за блоками нельзя/);
});

test('голова заблокирована верхней плитой, низ открыт → копать без приседа нельзя', () => {
  const { g } = gate({ slabs: true });
  const st = { feet: FEET, sneaking: false };
  g.setState(st);
  const cheat = g.checkDig({ target: { x: 3, y: 1, z: 0 } });
  assert.equal(cheat.ok, false, 'стоя под плитой копать нельзя — это andy-чит');
  assert.equal(cheat.code, 'must_crouch');
  assert.equal(cheat.cheat, 'physics');
  assert.match(cheat.fix, /bot\.crouch\(\)/);

  g.setState({ sneaking: true });
  const legal = g.checkDig({ target: { x: 3, y: 1, z: 0 } });
  assert.equal(legal.ok, true, `после приседа должно быть можно: ${legal.reason}`);
  // глаза опустились с 1.62 до 1.27 → дистанция пересчитана от новой позы
  assert.ok(legal.distance > 0);
});

test('полный блок на уровне головы = no-clip, а не «просто присядь»', () => {
  const { g, w } = gate({ slabs: true });
  w.set(0, 2, 0, { name: 'stone', solid: true }); // теперь не пролезает даже крадучись
  g.setState({ feet: FEET, sneaking: true });
  const v = g.checkDig({ target: { x: 3, y: 1, z: 0 } });
  assert.equal(v.ok, false);
  assert.equal(v.code, 'inside_block');
  assert.equal(v.cheat, 'noclip');
});

test('копка сквозь стену и сквозь закрытый блок блокируется как X-ray', () => {
  const throughWall = gate({ wall: true });
  const a = throughWall.g.checkDig({ target: { x: 3, y: 1, z: 0 } });
  assert.equal(a.ok, false);
  assert.equal(a.code, 'no_line_of_sight');
  assert.equal(a.cheat, 'xray');

  const buried = gate({ buried: true });
  const b = buried.g.checkDig({ target: { x: 4, y: 1, z: 0 } });
  assert.equal(b.ok, false);
  assert.equal(b.code, 'no_exposed_face');
  assert.equal(b.cheat, 'xray');
});

test('perception: то, чего агент не видел, он не может копать', () => {
  const { g, perception } = gate({ perception: true, deep: true });
  const snap = perception.observe({ feet: FEET, sneaking: false });
  assert.ok(snap.blocks.length > 0, 'что-то видно');
  assert.equal(snap.blocks.some((b) => b.y < 1 && b.name.includes('gold')), false, 'руда под полом не должна попасть в наблюдение');

  const v = g.checkDig({ target: { x: 1, y: -1, z: 0 } });
  assert.equal(v.ok, false);
  assert.equal(v.code, 'unknown_block');
  assert.equal(v.cheat, 'xray');
  assert.equal(perception.auditTarget({ x: 1, y: -1, z: 0 }).ok, false);
  assert.equal(perception.xrayAttempts, 1);
});

test('bedrock в выживании не ломается', () => {
  const { g } = gate({ bedrock: true });
  const v = g.checkDig({ target: { x: 1, y: 1, z: 0 } });
  assert.equal(v.ok, false);
  assert.equal(v.code, 'unbreakable');
  assert.equal(v.cheat, 'creative_only');
});

test('instabreak: блок быстрее половины теоретического времени — отказ', () => {
  const { g, clock } = gate();
  const target = { x: 3, y: 1, z: 0 };
  const start = g.checkDig({ target, item: null });
  assert.equal(start.ok, true);
  assert.equal(start.ticks, minDigTicks({ block: 'cobblestone', item: null }));

  g.noteDigStart({ target, item: null });
  clock.advance(100);
  const fast = g.checkDigCompletion({ target });
  assert.equal(fast.ok, false, '100 мс на cobblestone рукой — это instant break');
  assert.equal(fast.code, 'instabreak');
  assert.equal(fast.cheat, 'instant_break');

  g.noteDigStart({ target, item: null });
  const slow = g.checkDigCompletion({ target, elapsedMs: 4000 });
  assert.equal(slow.ok, true, slow.reason);
});

test('копка без сеанса копки (подмена пакета) — отказ', () => {
  const { g } = gate();
  const v = g.checkDigCompletion({ target: { x: 3, y: 1, z: 0 } });
  assert.equal(v.ok, false);
  assert.equal(v.code, 'no_dig_progress');
});

test('с открытым инвентарём копать нельзя (правило 1.20.5+)', () => {
  const { g } = gate();
  g.setState({ openScreen: 'inventory' });
  const v = g.checkDig({ target: { x: 3, y: 1, z: 0 } });
  assert.equal(v.ok, false);
  assert.equal(v.code, 'screen_open');
  assert.equal(v.cheat, 'inventory_mining');
});

test('ставить блок в себя, бить через весь зал и /give — нельзя', () => {
  const { g } = gate();
  const self = g.checkPlace({ target: { x: 0, y: 1, z: 0 }, face: 'up', item: 'cobblestone' });
  assert.equal(self.ok, false);
  assert.equal(self.code, 'inside_player');

  const far = g.checkAttack({ entity: { x: 4.5, y: 1.5, z: 0.5 } });
  assert.equal(far.ok, false);
  assert.equal(far.code, 'out_of_reach');
  assert.ok(far.distance > 3);

  const close = g.checkAttack({ entity: { x: 2, y: 1.5, z: 0.5 } });
  assert.equal(close.ok, true);

  assert.equal(g.checkMove({ to: { x: 40, y: 1, z: 0.5 }, mode: 'teleport' }).ok, false);
  assert.equal(g.checkMove({ to: { x: 40, y: 1, z: 0.5 }, mode: 'walk' }).code, 'teleport');

  for (const cmd of ['/give @s diamond', '/tp 1 2 3', 'gamemode creative', '/setblock 0 0 0 bedrock']) {
    assert.equal(g.checkCommand({ command: cmd }).ok, false, cmd);
  }
  assert.equal(g.checkCommand({ command: 'привет, я бот' }).ok, true);
});

test('audit-режим: пропускает, но помечает как нарушение', () => {
  const { g } = gate({ gate: { mode: 'audit' } });
  const v = g.checkDig({ target: { x: 6, y: 1, z: 0 } });
  assert.equal(v.ok, true, 'в audit-режиме действие проходит');
  assert.equal(v.code, 'out_of_reach');
  assert.equal(v.auditOnly, true);
  assert.equal(g.stats.violations.length, 1);
});

test('сводка гейта: что и сколько раз было отклонено', () => {
  const { g } = gate();
  g.checkDig({ target: { x: 6, y: 1, z: 0 } });
  g.checkDig({ target: { x: 6, y: 1, z: 1 } }); // вторая руда в 5.6 блока — тоже отказ
  g.checkCommand({ command: '/tp' });
  const s = g.summary();
  assert.equal(s.denied, 3);
  assert.equal(s.byCode.out_of_reach, 2);
  assert.equal(s.byCode.command, 1);
  assert.ok(s.denyRate > 0.9);
});
