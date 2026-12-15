/**
 * faircraft UI — Electron main-процесс.
 *
 *   npm run ui:electron
 *
 * Что здесь важно для честности и для безопасности:
 *  · все вызовы модели и подключения к серверу живут В ЭТОМ процессе (nodeIntegration: false,
 *    contextIsolation: true) — окно не видит ключей и не может стрелять запросами само;
 *  · IPC-каналы — белый список и совпадает с маршрутами src/ui/api.js;
 *  · если Electron не установлен (CI, песочница, сервер без дисплея), мы не падаем с
 *    загадочной ошибкой, а подсказываем запускать веб-режим `npm run ui`.
 */

'use strict';

const path = require('node:path');

function requireSafe(name) {
  try { return require(name); } catch { return null; }
}

const electron = requireSafe('electron');
const { app, BrowserWindow, ipcMain, shell, Menu } = electron ?? {};

if (!app) {
  console.error('\nElectron не установлен.\n  npm i -D electron     — чтобы собрать десктоп-окно\n  npm run ui              — тот же интерфейс в браузере (работает без Electron)\n');
  process.exit(1);
}

let win = null;
let api = null;
let stack = null;
const PORT = Number(process.env.FAIRCRAFT_UI_PORT || 3949);
const REMOTE = process.env.FAIRCRAFT_UI_URL || null;

const bus = {
  emit(type, data) { if (win && !win.isDestroyed()) win.webContents.send('faircraft:event', { type, data }); },
};

async function bootStack() {
  // src — ESM, поэтому динамический import из CJS-мэйна
  const { createStack } = await import(path.join(__dirname, '..', 'src', 'index.js'));
  const { createFakeBot, FakeClock, SimpleWorld } = await import(path.join(__dirname, '..', 'src', 'body', 'fake.js'));
  const { createApi } = await import(path.join(__dirname, '..', 'src', 'ui', 'api.js'));
  const { demoWorld, scriptedTransport } = await import(path.join(__dirname, '..', 'src', 'ui', 'run.js'));

  const world = demoWorld({});
  const bot = createFakeBot({
    world, feet: { x: 1.5, y: 64, z: 0.5 }, heldItem: 'iron_pickaxe',
    inventory: [{ name: 'dirt', count: 64 }, { name: 'cobblestone', count: 32 }, { name: 'oak_log', count: 8 }, { name: 'coal', count: 3 }, { name: 'torch', count: 4 }],
    clock: new FakeClock(0),
  });
  bot.entities = [{ name: 'creeper', x: 4, y: 64, z: 1, health: 20 }];
  bot.time = () => 13800;

  stack = createStack({
    world, bot,
    version: process.env.FAIRCRAFT_VERSION || '1.21.6',
    language: process.env.FAIRCRAFT_LANGUAGE || 'ru',
    transport: process.env.LLM_BASE_URL || process.env.LLM_API_KEY ? null : scriptedTransport({ failAfter: 6 }),
    baseUrl: process.env.LLM_BASE_URL || undefined,
    model: process.env.LLM_MODEL || undefined,
    apiKey: process.env.LLM_API_KEY || undefined,
    offlinePolicy: process.env.FAIRCRAFT_OFFLINE || 'secondary',
    secondary: { enabled: process.env.FAIRCRAFT_SECONDARY !== 'off' },
    tts: { enabled: true, engine: process.env.FAIRCRAFT_TTS || 'auto' },
    search: false,
    log: (m) => console.log(`[agent] ${m}`),
  });
  api = createApi({ stack, bus, log: (m) => console.log(`[ui] ${m}`) });
  return api;
}

const ROUTES = [
  ['GET', '/state'], ['POST', '/chat'], ['POST', '/goal'], ['GET', '/holo'], ['POST', '/holo/blueprint'],
  ['GET', '/thoughts'], ['GET', '/actions'], ['POST', '/speak'], ['GET', '/voices'], ['POST', '/settings'],
  ['GET', '/help'], ['GET', '/help/where'], ['POST', '/help/config'], ['POST', '/help/doctor'],
  ['POST', '/help/site'], ['POST', '/help/triage'],
];

function wireIpc() {
  for (const [method, route] of ROUTES) {
    ipcMain.handle(`faircraft:${method} ${route}`, (_e, body) => api.call(method, route, body ?? {}));
  }
  // универсальный канал: renderer зовёт invoke(method, path, body)
  ipcMain.handle('faircraft:invoke', async (_e, method, p, body) => {
    if (!ROUTES.some(([m, r]) => m === String(method).toUpperCase() && r === String(p).split('?')[0])) {
      return { ok: false, error: `канал не разрешён: ${method} ${p}` };
    }
    return api.call(String(method).toUpperCase(), p, body ?? {});
  });
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 950, minWidth: 900, minHeight: 620,
    backgroundColor: '#0b0f14', title: 'faircraft — агент Minecraft',
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false,
      additionalArguments: REMOTE ? ['--faircraft-remote'] : ['--faircraft-ipc'],
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Файл', submenu: [{ role: 'quit', label: 'Выход' }] },
    { label: 'Вид', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { role: 'togglefullscreen' }] },
    {
      label: 'Агент',
      submenu: [
        { label: 'Цель: добыть железо', click: () => win.webContents.send('faircraft:quick', 'добыть 6 iron_ore') },
        { label: 'Цель: построить нору', click: () => win.webContents.send('faircraft:quick', 'построй нору') },
        { type: 'separator' },
        { label: 'Где взять ключ сервиса модели', click: () => win.webContents.send('faircraft:goto-help', 'openai') },
        { label: 'Открыть репозиторий', click: () => shell.openExternal('https://github.com/GDYFRRTTRRYT/super-duper-pancake') },
      ],
    },
    { label: 'Справка', role: 'help', submenu: [{ label: 'Как настроить конфигурацию', click: () => win.webContents.send('faircraft:goto-help', '') }] },
  ]));

  // ссылки только наружу, никогда внутрь окна
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });

  if (REMOTE) {
    await win.loadURL(REMOTE);
    return;
  }
  await bootStack();
  wireIpc();
  await win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}).catch((err) => {
  console.error('faircraft: не удалось запустить окно:', err?.message ?? err);
  console.error('попробуй веб-режим: npm run ui');
  app.quit();
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
