/**
 * Каноны ванильного выживания (Minecraft Java).
 *
 * Всё, что выходит за эти числа, — чит: серверный античит (GrimAC и т.п.)
 * или сам сервер это отклонит. Мы проверяем ДО отправки пакета, поэтому
 * нейросеть физически не может отправить запрещённое действие.
 *
 * Источники констант: атрибуты 1.20.5+ `minecraft:player/block_interaction_range`
 * (=4.5) и `minecraft:player/entity_interaction_range` (=3.0), формула добычи
 * блоков из Minecraft Wiki / SurvivalMode#getDestroySpeed, размеры хитбокса игрока.
 */

export const VANILLA = {
  tickMs: 50,
  ticksPerSecond: 20,

  player: {
    width: 0.6,
    heightStanding: 1.8,
    heightSneaking: 1.5,
    eyeStanding: 1.62,
    eyeSneaking: 1.27,
  },

  reach: {
    /** до блока: от глаз до точки на грани, в блоках */
    block: 4.5,
    /** до сущности (удар/взрослый interaction) */
    entity: 3.0,
    /** запас на задержку пакета; больше — уже reach-чит */
    tolerance: 0.05,
  },

  /** сколько мира агент имеет право «знать» без того, чтобы увидеть */
  view: {
    radiusBlocks: 32,
    heightAbove: 16,
    heightBelow: 16,
  },

  motion: {
    walkSpeed: 4.317,
    sprintSpeed: 5.613,
    /** самый высокий легальный подъём за один прыжок */
    jumpRise: 1.2525,
    /** сколько тиков тело может быть в воздухе после прыжка по дуге */
    jumpAirTicks: 12,
    /** предельная скорость падения (blocks/s), выше — только элитры/чит */
    maxFallSpeed: 78.4,
    /** смещение за один тик больше этого значения = телепорт/сквозь стену */
    teleportJump: 12,
    /** легальный сдвиг по вертикали за тик при свободном падении (blocks/tick) */
    gravityPerTick: 0.08,
    maxFallPerTick: 3.92,
  },

  dig: {
    /** гейт требует эту долю теоретического времени: 0.5 = ловим копку быстрее 2× нормы */
    latencyTolerance: 0.5,
    unbreakable: new Set([
      'bedrock', 'end_portal_frame', 'end_portal', 'barrier', 'light',
      'structure_block', 'jigsaw', 'command_block', 'chain_command_block',
      'repeating_command_block',
    ]),
  },
};

/** Твёрдость блоков (выборка самых частых; остальное — из minecraft-data в рантайме). */
export const HARDNESS = {
  air: 0,
  grass_block: 0.6, dirt: 0.5, coarse_dirt: 0.5, dirt_path: 0.5, farmland: 0.5,
  sand: 0.5, red_sand: 0.5, gravel: 0.6, clay: 0.6, snow: 0.2, moss_block: 0.1,
  stone: 1.5, cobblestone: 2, mossy_cobblestone: 2, granite: 1.5, diorite: 1.5,
  andesite: 1.5, deepslate: 3, cobbled_deepslate: 3.5, tuff: 1.5, calcite: 0.75,
  netherrack: 0.4, soul_sand: 0.5, soul_soil: 0.5, basalt: 1.25, blackstone: 1,
  end_stone: 3, obsidian: 50, crying_obsidian: 50,
  oak_log: 2, birch_log: 2, spruce_log: 2, jungle_log: 2, acacia_log: 2, dark_oak_log: 2,
  mangrove_log: 2, cherry_log: 2, crimson_stem: 2, warped_stem: 2,
  oak_planks: 2, crafting_table: 2.5, chest: 2.5, bookshelf: 1.5, ladder: 0.4,
  coal_ore: 3, deepslate_coal_ore: 4.5,
  iron_ore: 3, deepslate_iron_ore: 4.5,
  copper_ore: 3, deepslate_copper_ore: 4.5,
  gold_ore: 3, deepslate_gold_ore: 4.5, nether_gold_ore: 3,
  redstone_ore: 3, deepslate_redstone_ore: 4.5,
  lapis_ore: 3, deepslate_lapis_ore: 4.5,
  diamond_ore: 3, deepslate_diamond_ore: 4.5,
  emerald_ore: 3, deepslate_emerald_ore: 4.5,
  ancient_debris: 30,
  glass: 0.3, ice: 0.5, packed_ice: 0.5, torch: 0, flower_pot: 0,
  wheat: 0, tall_grass: 0,
};

/** Скорость предмета по «своему» блоку (minecraft-data: item.blockHarvestLevel/speed). */
export const TOOL_SPEED = {
  wooden_pickaxe: 2, stone_pickaxe: 4, iron_pickaxe: 6, golden_pickaxe: 12, diamond_pickaxe: 8, netherite_pickaxe: 9,
  wooden_axe: 2, stone_axe: 4, iron_axe: 6, golden_axe: 12, diamond_axe: 8, netherite_axe: 9,
  wooden_shovel: 2, stone_shovel: 4, iron_shovel: 6, golden_shovel: 12, diamond_shovel: 8, netherite_shovel: 9,
  wooden_hoe: 2, stone_hoe: 4, iron_hoe: 6, diamond_hoe: 8, netherite_hoe: 9,
  shears: 5, sword: 1.5,
};

const PICKAXE = /^(.*_ore$|ancient_debris|.*_ore_|.*glazed_terracotta)$/;
const PICKAXE_NAMES = new Set([
  'stone', 'cobblestone', 'mossy_cobblestone', 'granite', 'diorite', 'andesite',
  'deepslate', 'cobbled_deepslate', 'tuff', 'calcite', 'netherrack', 'basalt',
  'blackstone', 'end_stone', 'obsidian', 'crying_obsidian', 'glowstone', 'nether_bricks',
  'stone_bricks', 'prismarine', 'sandstone', 'red_sandstone', 'terracotta', 'bricks',
  'diamond_block', 'iron_block', 'gold_block', 'emerald_block', 'lapis_block', 'coal_block',
  'respawn_anchor', 'anvil', 'enchanting_table', 'furnace', 'blast_furnace', 'smoker',
]);
const AXE_NAMES = new Set([
  'crafting_table', 'chest', 'barrel', 'bookshelf', 'ladder', 'fence', 'door',
  'oak_planks', 'birch_planks', 'spruce_planks', 'jungle_planks', 'acacia_planks',
  'dark_oak_planks', 'mangrove_planks', 'cherry_planks', 'bamboo_block',
]);
const SHOVEL_NAMES = new Set([
  'grass_block', 'dirt', 'coarse_dirt', 'dirt_path', 'farmland', 'sand', 'red_sand',
  'gravel', 'clay', 'snow_block', 'soul_sand', 'soul_soil', 'podzol', 'muddy_mangrove_roots',
]);
/** Инструмент, обязательный для дропа (иначе блок вообще не выпадет). */
const HARVEST_LEVEL = {
  // каменное семейство и угли не дропаются рукой — это тоже «правило честности»
  cobblestone: 'wooden', stone: 'wooden', deepslate: 'wooden', granite: 'wooden', andesite: 'wooden',
  diorite: 'wooden', mossy_cobblestone: 'wooden', coal_ore: 'wooden', deepslate_coal_ore: 'wooden',
  nether_quartz_ore: 'wooden', quartz_block: 'wooden',
  obsidian: 'diamond', crying_obsidian: 'diamond', ancient_debris: 'diamond',
  diamond_ore: 'iron', deepslate_diamond_ore: 'iron', emerald_ore: 'iron',
  deepslate_emerald_ore: 'iron', gold_ore: 'iron', deepslate_gold_ore: 'iron',
  redstone_ore: 'iron', deepslate_redstone_ore: 'iron',
  iron_ore: 'stone', deepslate_iron_ore: 'stone', lapis_ore: 'stone',
  deepslate_lapis_ore: 'stone', copper_ore: 'stone', deepslate_copper_ore: 'stone',
};

/** Какая категория инструмента «правильная» для блока. */
export function toolKind(name) {
  const base = String(name || '').replace(/^minecraft:/, '');
  if (PICKAXE.test(base) || PICKAXE_NAMES.has(base)) return 'pickaxe';
  if (base.endsWith('_log') || base.endsWith('_wood') || base.endsWith('_planks') ||
    base.endsWith('_stem') || base.endsWith('_hyphae') || AXE_NAMES.has(base) ||
    base.includes('sign') || base.includes('_door')) return 'axe';
  if (SHOVEL_NAMES.has(base) || base.endsWith('_dirt') || base.endsWith('_sand')) return 'shovel';
  if (base.endsWith('_wool') || base === 'cobweb' || base === 'vine' || base.endsWith('_leaves')) return 'shears';
  return null;
}

/** Требование к уровню инструмента, чтобы дроп не потерялся. */
export function harvestLevel(name) {
  return HARVEST_LEVEL[String(name || '').replace(/^minecraft:/, '')] ?? null;
}

const LEVEL_ORDER = { wooden: 0, gold: 0, stone: 1, iron: 2, diamond: 3, netherite: 4 };

/** Уровень материала инструмента по имени предмета. */
export function itemLevel(item) {
  const base = String(item || '').replace(/^minecraft:/, '');
  const kind = base.split('_')[0];
  return kind in LEVEL_ORDER ? LEVEL_ORDER[kind] : -1;
}

/** { speed, correct } — что даст ванильная формула для этого блока этим предметом. */
export function digProfile({ block, item, haste = 0, customHardness, customToolKind }) {
  const base = String(block || '').replace(/^minecraft:/, '');
  const hardness = customHardness ?? HARDNESS[base] ?? 1;
  const kind = customToolKind ?? toolKind(base);
  const speed = item ? (TOOL_SPEED[String(item).replace(/^minecraft:/, '')] ?? 1) : 1;
  const correct = kind ? String(item || '').includes(kind) : false;
  const required = harvestLevel(base);
  const harvestable = required == null || (correct && itemLevel(item) >= LEVEL_ORDER[required]);
  let effective = speed;
  if (effective > 1 && !correct) effective /= 5;
  if (haste > 0) effective *= 1 + 0.2 * haste;
  return { hardness, kind, correct, harvestable, required, speed: effective };
}

/**
 * Минимальная длительность копки в тиках — нижняя граница, на которую имеет право
 * сослаться античит-гейт.
 *
 * Формула совпадает по смыслу с таблицей времени добычи Minecraft Wiki:
 *   seconds = 1.5 × hardness / effectiveToolSpeed,
 *   effectiveToolSpeed = speed, если инструмент «правильный», иначе speed/5 (либо 1 для рук).
 * Точное число тиков в конкретной версии отличается (задержка сброса прогресса, haste/fatigue,
 * пинг), поэтому гейт требует не 100% теоретического времени, а `VANILLA.dig.latencyTolerance`
 * от него — так легальная копка с 200 мс пинга проходит, а instabreak/quickdig в 2-5 раз
 * быстрее физически невозможны.
 */
export function minDigTicks({ block, item, haste = 0, customHardness, customToolKind }) {
  const base = String(block || '').replace(/^minecraft:/, '');
  if (VANILLA.dig.unbreakable.has(base)) return Infinity;
  const { hardness, speed } = digProfile({ block, item, haste, customHardness, customToolKind });
  if (hardness <= 0) return 1;
  const seconds = (1.5 * hardness) / Math.max(0.05, speed);
  return Math.max(1, Math.ceil(seconds * VANILLA.ticksPerSecond));
}

/** то же в миллисекундах, уже с запасом на пинг — что именно требует гейт */
export function minDigMs(args, tolerance = VANILLA.dig.latencyTolerance) {
  const t = minDigTicks(args);
  return Number.isFinite(t) ? t * VANILLA.tickMs * tolerance : Infinity;
}
