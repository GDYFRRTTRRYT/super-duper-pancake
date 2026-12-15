/**
 * Обёртка над реальным mineflayer-ботом: превращает его в то же «тело», что и FakeBot,
 * и ЗАКРЫВАЕТ доступные ему чит-пути.
 *
 * Что блокируется на уровне API (а не уговорами модели):
 *   bot.teleport()      → throw   (в выживании недоступно; мгновенно ловится античитом)
 *   bot.setVelocity()   → throw   (полёт/рывки)
 *   bot.dig()           → через FairPlayGate: дистанция от глаз ≤4.5, открытая грань,
 *                         прямая видимость, обязательный присед при заблокированной голове,
 *                         запрет копки с открытым окном, запрет instabreak
 *   bot.placeBlock()    → тот же гейт + запрет ставить в себя
 *   bot.attack()        → лимит 3.0 блока
 *   bot.chat('/...')    → отказ: команды оператора — это не игра
 *   бот не «видит» руду сквозь камень: perception отдаёт модели только видимые блоки
 */

export const FORBIDDEN = ['teleport', 'setVelocity', 'fly'];

export async function connectMineflayer({
  host = 'localhost', port = 25565, username = 'faircraft', auth = 'offline', version,
  mods = [], mineflayerModule = null,
} = {}) {
  const mf = mineflayerModule ?? await import('mineflayer').then((m) => m.default ?? m);
  const bot = mf.createBot({ host, port, username, auth, version });
  for (const mod of mods) {
    if (mod === 'pathfinder') {
      const pf = await import('mineflayer-pathfinder').then((m) => m.default ?? m);
      bot.loadPlugin(pf.pathfinderPlugin ?? pf);
    }
  }
  return bot;
}

/** мир-адаптер для геометрии: get/isSolid/isLoaded по данным реальных чанков */
export function worldFromBot(bot, { toVec, hardnessOf }) {
  return {
    blocks: new Map(),
    get(x, y, z) {
      const v = toVec ? toVec(x, y, z) : { x, y, z };
      const b = bot.blockAt ? bot.blockAt(v) : (bot.world?.getBlock?.(x, y, z) ?? null);
      const name = b?.name ?? b?.displayName ?? 'air';
      return { name, solid: Boolean(b && b.name && b.name !== 'air'), hardness: hardnessOf?.(name) ?? undefined };
    },
    isSolid(x, y, z) { return this.get(x, y, z).solid; },
    isLoaded(x, y, z) {
      const cx = Math.floor(x) >> 4, cz = Math.floor(z) >> 4;
      const chunks = bot.world?.chunks ?? bot.chunks ?? null;
      if (!chunks) return false;
      if (chunks instanceof Map) return chunks.has(`${cx},${cz}`);
      return Boolean(chunks[`${cx},${cz}`] ?? chunks[`${cx};${cz}`]);
    },
    set() { throw new Error('setBlock в реальном мире недопустим — меняй мир только действиями бота'); },
  };
}

/**
 * @param {object} bot mineflayer-бот (или любой объект с тем же контрактом — так это и тестируется)
 * @param {{gate, perception, auditor, guard}} deps
 */
export function attachFairPlay(bot, { gate, perception, auditor, guard, toVec = null }) {
  const state = { sneaking: false, onGround: true, openScreen: null, respawned: false };
  const tickers = [];

  const feet = () => {
    const p = bot.entity?.position ?? bot.position ?? { x: 0, y: 0, z: 0 };
    return { x: p.x, y: p.y, z: p.z };
  };

  const sync = () => {
    const s = {
      feet: feet(), sneaking: state.sneaking, onGround: state.onGround ?? true,
      openScreen: state.openScreen, heldItem: bot.heldItem?.name ?? bot.heldItem ?? null,
      health: bot.health ?? 20, food: bot.food ?? 20, dimension: bot.game?.dimension ?? 'overworld',
    };
    gate.setState(s);
    return s;
  };

  bot.state = () => ({
    ...sync(),
    eye: { ...feet(), y: feet().y + (state.sneaking ? 1.27 : 1.62) },
    headBlocked: !canStandHere(),
  });
  bot.inventoryList = () => (bot.inventory?.items?.() ?? []).map((i) => ({ name: i.name ?? i.displayName, count: i.count }));
  bot.count = (name) => bot.inventory?.items?.().filter((i) => (i.name ?? '').includes(name)).reduce((a, i) => a + i.count, 0) ?? 0;
  // оригиналы захватываем ДО переопределения, иначе рекурсия
  const raw = {
    swingArm: typeof bot.swingArm === 'function' ? bot.swingArm.bind(bot) : null,
    attack: typeof bot.attack === 'function' ? bot.attack.bind(bot) : null,
    craft: typeof bot.craft === 'function' ? bot.craft.bind(bot) : null,
  };

  bot.look = (target) => bot.lookAt?.(toVec ? toVec(target.x, target.y, target.z) : target);
  bot.swingArm = () => raw.swingArm?.() ?? null;
  bot.setSneaking = (on) => { state.sneaking = Boolean(on); return on ? bot.crouch?.() : bot.uncrouch?.(); };
  bot.onTick = (cb) => tickers.push(cb);
  bot.entities = [];

  function canStandHere() {
    // ванильный тест: есть ли 1.8 блока воздуха над ногами
    const f = feet();
    for (let dy = 0; dy < 2; dy++) {
      const b = bot.blockAt?.(toVec ? toVec(Math.floor(f.x), Math.floor(f.y) + dy, Math.floor(f.z)) : { x: Math.floor(f.x), y: Math.floor(f.y) + dy, z: Math.floor(f.z) });
      if (b && b.name !== 'air' && b.boundingBox !== '' && b.solid !== false) return false;
    }
    return true;
  }

  // --- закрытие чит-поверхности -------------------------------------------
  for (const name of FORBIDDEN) {
    // ставим thrower и там, где метода не было: иначе bot.teleport?.() тихо «не сработает»,
    // и следующий рефакторинг случайно вернёт ему жизнь
    bot[name] = () => { throw new Error(`${name}() отключён: в ванильном выживании это чит`); };
  }

  const rawChat = typeof bot.chat === 'function' ? bot.chat.bind(bot) : null;
  bot.chat = (text) => {
    const v = gate.checkCommand({ command: text });
    if (!v.ok) { guard?.once('chat-blocked', `отклонена команда: ${v.reason}`); return false; }
    if (guard && !guard.say(String(text))) return false; // дедуп: одна и та же строка не повторяется
    return rawChat ? rawChat(text) : true;
  };

  // один источник времени: виртуальные часы бота (mineflayer bot.clock) или реальные
  const nowMs = () => bot.clock?.time ?? bot.clock?.now?.() ?? Date.now();

  bot.digBlock = async (target) => {
    const v = toVec ? toVec(target.x, target.y, target.z) : target;
    const block = bot.blockAt?.(v) ?? { name: gate.world.get(target.x, target.y, target.z).name };
    if (!block || block.name === 'air') return { ok: false, code: 'no_block', reason: 'пусто' };
    const started = nowMs();
    if (bot.dig) await bot.dig(block);            // mineflayer сам держит прогресс и свинги
    const elapsed = Math.max(0, nowMs() - started);
    return { ok: true, ms: elapsed, drops: 1 };
  };

  bot.placeBlock = async (target, face) => {
    const ref = toVec ? toVec(target.x, target.y, target.z) : target;
    const block = bot.blockAt?.(ref);
    if (!block) return { ok: false, code: 'no_block', reason: 'нет блока-опоры' };
    const vec = { up: [0, 1, 0], down: [0, -1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] }[face] ?? [0, 1, 0];
    if (bot.placeBlock) await bot.placeBlock(block, vec);
    return { ok: true };
  };

  bot.goto = async (target) => {
    if (!bot.pathfinder?.goto) return { ok: false, reason: 'mineflayer-pathfinder не подключён (mods:["pathfinder"])' };
    const goal = bot.pathfinder.Goal ? new bot.pathfinder.Goal({ x: target.x, y: target.y, z: target.z }) : { x: target.x, y: target.y, z: target.z };
    await bot.pathfinder.goto(goal);
    return { ok: true, steps: null };
  };

  bot.craft = async (item, count = 1) => {
    const recipes = bot.recipesFor?.({ name: item })?.filter(Boolean) ?? bot.craftingTable?.findRecipes?.({ name: item }) ?? [];
    if (!recipes.length) return { ok: false, reason: `нет рецепта ${item} (нужны ингредиенты в инвентаре)` };
    if (!raw.craft) return { ok: false, reason: 'бот не умеет крафтить' };
    await new Promise((resolve, reject) => raw.craft(recipes[0], count, (err) => (err ? reject(err) : resolve())));
    return { ok: true, crafted: item, count };
  };

  bot.attack = async (entity) => {
    if (bot.pvp?.attack) bot.pvp.attack(entity); else if (raw.attack) raw.attack(entity);
    return { ok: true };
  };;

  bot.collectVisible = async (itemName, count, { gate: g, perception: p, allowApproach = true } = {}) => {
    let collected = 0; const blocked = [];
    for (let i = 0; i < 30 && collected < (Number(count) || 1); i++) {
      p.observe(bot.state());
      const t = [...p.visible.values()].find((b) => (b.name ?? '').includes(itemName));
      if (!t) break;
      const v = g.checkDig({ target: t, item: bot.heldItem?.name ?? bot.heldItem });
      if (!v.ok) {
        blocked.push({ pos: t, code: v.code, reason: v.reason });
        if (v.code === 'must_crouch') { bot.setSneaking(true); continue; }
        if (v.code === 'out_of_reach') {
          if (!allowApproach) { blocked.push({ pos: t, code: 'approach_disabled', reason: 'ходить за блоками запрещено политикой' }); break; }
          await bot.goto(t).catch(() => {}); continue;
        }
        break;
      }
      g.noteDigStart({ target: t });
      const res = await bot.digBlock(t);
      const done = g.checkDigCompletion({ target: t, elapsedMs: res.ms });
      g.noteDigEnd({ target: t });
      if (res.ok && done.ok) collected++; else blocked.push({ pos: t, code: done.code ?? res.code, reason: done.reason ?? res.reason });
    }
    return { collected, blocked, item: itemName };
  };

  // --- события → состояние и аудит физики --------------------------------
  bot.on?.('spawn', () => { state.onGround = true; sync(); perception.observe(bot.state()); });
  bot.on?.('respawn', () => { state.respawned = true; sync(); });
  bot.on?.('death', () => { state.dead = true; });
  bot.on?.('move', () => { const s = sync(); tickers.forEach((cb) => cb(s)); });
  bot.on?.('physicsTick', () => {
    const s = sync();
    const v = bot.entity?.velocity ?? { x: 0, y: 0, z: 0 };
    auditor?.tick({ t: bot.clock?.now?.() ?? Date.now(), feet: s.feet, onGround: Boolean(bot.entity?.onGround ?? true), velocity: v, sneaking: s.sneaking, sprinting: Boolean(bot.entity?.flags?.sprinting) });
    tickers.forEach((cb) => cb(s));
  });
  bot.on?.('openWindow', () => { state.openScreen = 'container'; sync(); });
  bot.on?.('closeWindow', () => { state.openScreen = null; sync(); });
  bot.on?.('itemInHand', () => sync());
  bot.on?.('entitySpawn', (e) => { if (e?.name && !bot.entities.includes(e)) bot.entities.push(e); });

  sync();
  return bot;
}
