#!/usr/bin/env node
/**
 * Запуск интерфейса. Один и тот же стек обслуживает браузер (HTTP + SSE) и Electron (IPC).
 *
 *   npm run ui                                   # демо-мир: карьер, сосульки, лава, крипер
 *   npm run ui -- --port 3000                    # свой порт
 *   npm run ui -- --base http://127.0.0.1:11434/v1 --model qwen2.5-coder:7b   # настоящая модель
 *   npm run ui:electron                          # то же самое в окне Electron
 */

import { createStack } from '../index.js';
import { createFakeBot, FakeClock } from '../body/fake.js';
import { SimpleWorld } from '../fairness/world.js';
import { VANILLA } from '../fairness/rules.js';
import { createUiServer } from './server.js';

const args = process.argv.slice(2);
export const arg = (name, def = null) => {
  const i = args.indexOf(`--${name}`);
  if (i >= 0 && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) return args[i + 1];
  return args.includes(`--${name}`) ? true : def;
};

/** карьер с опасностями: руды, колонна с dripstone, лавовая ячейка, обрыв, крипер рядом */
export function demoWorld({ far = false } = {}) {
  const w = new SimpleWorld();
  for (let x = -2; x <= 11; x++) {
    for (let z = -2; z <= 11; z++) {
      w.set(x, 63, z, { name: 'stone', solid: true });
      if (x < 4 || z < 2) continue;
      w.set(x, 64, z, { name: 'air', solid: false });
    }
  }
  const veins = [[3, 64, 1, 'coal_ore'], [5, 64, 3, 'iron_ore'], [6, 64, 2, 'iron_ore'], [8, 64, 5, 'diamond_ore'], [7, 64, 6, 'gold_ore'], [2, 64, 4, 'copper_ore']];
  for (const [x, y, z, name] of veins) w.set(x, y, z, { name, solid: true });
  // навес, под которым мысленно «живёт» агент, и колонна с сосулькой
  w.set(0, 66, 0, { name: 'stone', solid: true });
  w.set(1, 66, 0, { name: 'stone', solid: true });
  w.set(1, 67, 0, { name: 'dripstone_block', solid: true });
  w.set(1, 68, 0, { name: 'pointed_dripstone', solid: true });
  // лава в паре блоков от прохода
  w.set(6, 63, 8, { name: 'lava', solid: false });
  w.set(7, 63, 8, { name: 'lava', solid: false });
  // обрыв: под ногами на x=10 ничего нет
  for (let z = -2; z <= 11; z++) w.set(10, 63, z, null);
  return w;
}

/** мозг-демо: сначала честные команды, потом попытка почитить, потом офлайн (включается второй ИИ) */
export function scriptedTransport({ failAfter = 6, model = 'demo' } = {}) {
  let turn = 0;
  return async ({ state }) => {
    turn++;
    const feed = () => (state?.visible_blocks ?? state?.blocks ?? []).slice(0, 12).map((b) => [`${b.x},${b.y},${b.z}`, b.name]);
    const at = (name) => feed().find(([, n]) => n.includes(name))?.[0] ?? null;
    if (turn > failAfter) throw new Error('ETIMEDOUT: мозг недоступен (демо-обрыв)');
    const target = at('iron_ore') ?? at('coal_ore') ?? at('diamond_ore') ?? at('stone');
    const text = [
      `!status`,
      turn % 5 === 0 ? '!dig 999,64,999' : '',                 // далеко: гейт откажет
      turn % 7 === 0 ? '/give @s diamond' : '',                 // команда оператора: гейт откажет
      target ? `!dig ${target}` : '!collect stone 2',
      turn % 3 === 0 ? 'копаю и думаю вслух' : '',
    ].filter(Boolean).join('\n');
    return { text, model };
  };
}

export async function runUi({
  port = Number(arg('port', process.env.PORT ?? 3000)), host = arg('host', '0.0.0.0'),
  real = false, version = arg('version', '1.21.6'), language = arg('language', 'ru'),
  baseUrl = arg('base', process.env.LLM_BASE_URL), model = arg('model', process.env.LLM_MODEL),
  apiKey = arg('key', process.env.LLM_API_KEY), offline = arg('offline', 'secondary'),
  secondaryOff = args.includes('--secondary-off'), ttsEngine = arg('tts', 'none'),
  far = false, log = (m) => console.log(`[ui] ${m}`),
} = {}) {
  const world = demoWorld({ far });
  const bot = createFakeBot({
    world, feet: { x: 1.5, y: 64, z: 0.5 }, heldItem: 'iron_pickaxe',
    inventory: [{ name: 'dirt', count: 64 }, { name: 'cobblestone', count: 32 }, { name: 'oak_log', count: 8 }, { name: 'coal', count: 3 }, { name: 'torch', count: 4 }, { name: 'bread', count: 2 }],
    clock: new FakeClock(0),
  });
  bot.entities = [{ name: 'creeper', x: 4, y: 64, z: 1, health: 20 }, { name: 'skeleton', x: 9, y: 64, z: 7, health: 20 }];
  bot.time = () => 13800; // ночь: темнота тоже опасность

  const useReal = real && (baseUrl || apiKey);
  const transport = useReal
    ? null
    : scriptedTransport({ failAfter: Number(arg('fail-after', 5)) });

  const stack = createStack({
    world, bot, version, language,
    transport, baseUrl: useReal ? baseUrl : undefined, model: useReal ? model : undefined, apiKey: useReal ? apiKey : undefined,
    offlinePolicy: offline,
    secondary: { enabled: !secondaryOff, maxSteps: 160, hazards: true, thinkAloud: true, baseUrl: arg('secondary-base', undefined), model: arg('secondary-model', undefined) },
    tts: { enabled: true, engine: ttsEngine === 'none' ? 'none' : ttsEngine },
    search: false,
    rules: { ...VANILLA, dig: VANILLA.dig },
    log,
  });

  const ui = await createUiServer({ stack, port, host, log });
  log(`агент ${stack.agent.name} · язык ${stack.agent.i18n.lang} · офлайн-политика ${offline} · второй ИИ ${secondaryOff ? 'выключен' : 'включён'}`);
  return { ui, stack, bot, world };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { ui } = await runUi();
  console.log(`\nfaircraft UI: ${ui.url}   (Electron: npm run ui:electron)\nctrl+c — остановить`);
  process.on('SIGINT', () => { ui.stop().then(() => process.exit(0)); });
}
