/**
 * Язык (как settings.language в mindcraft) и озвучка (speak_model + папка voices/).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createStack, createFakeBot, SimpleWorld } from '../src/index.js';
import { createI18n, normalizeLanguage, LANGS, LANGUAGE_LIST } from '../src/i18n.js';
import { createTts, detectEngine, ENGINES } from '../src/tts.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const fsImpl = { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync };

test('выбор языка: 5 языков, нормализация написания и честный фолбэк', () => {
  assert.deepEqual(LANGUAGE_LIST, ['ru', 'en', 'de', 'uk', 'tr']);
  assert.equal(normalizeLanguage('Deutsch'), 'de');
  assert.equal(normalizeLanguage('ru-RU'), 'ru');
  assert.equal(normalizeLanguage('Українська'), 'uk');
  assert.equal(normalizeLanguage('klingon'), 'en', 'неизвестный язык обязан упасть в fallback, а не в пустоту');
  assert.equal(normalizeLanguage(undefined), 'en');
  for (const lang of LANGUAGE_LIST) {
    const i = createI18n({ language: lang });
    assert.ok(i.name && i.voiceTag.includes('-'), `${lang}: нет voiceTag`);
    assert.match(i.prompt('who', 'andy', null), /andy/);
    assert.match(i.refusal('out_of_reach', { distance: 5.6, limit: 4.5 }), /5\.6/);
    assert.ok(i.toolHelp('dig')?.length > 8, `${lang}: пустое описание !dig`);
  }
});

test('язык меняет всё, что видит модель: промпт, команды, отказы', async () => {
  const world = new SimpleWorld();
  for (let x = -1; x <= 8; x++) world.set(x, 0, 0, { name: 'stone', solid: true });
  world.set(6, 1, 0, { name: 'coal_ore', solid: true });
  const bot = createFakeBot({ world, feet: { x: 0.5, y: 1, z: 0.5 }, heldItem: 'iron_pickaxe' });
  const stack = createStack({ world, bot, version: '1.21.6', search: false, name: 'greta', log: () => {}, language: 'de' });

  const sys = stack.agent.systemPrompt();
  assert.match(sys, /Du bist greta/);
  assert.match(sys, /Befehle:/);
  assert.match(sys, /Vom Server erzwungene Regeln/);
  assert.ok(!sys.includes('Ты —'), 'русский не должен остаться в немецком промпте');

  const verdict = await stack.agent.execute('dig', ['6,1,0']);
  assert.equal(verdict.ok, false);
  assert.match(verdict.reason, /zu weit/, `отказ не переведён: ${verdict.reason}`);

  // и обратно: ru остаётся родным поведением по умолчанию
  const ru = createStack({ world: new SimpleWorld(), bot: createFakeBot({ world: new SimpleWorld() }), name: 'andy', log: () => {}, version: '1.21.6', search: false });
  assert.match(ru.agent.systemPrompt(), /Ты — andy/);
});

test('озвучка: движок, очередь и тихий no-op, когда говорить нечем', async () => {
  assert.equal(detectEngine({ platform: 'linux', env: {}, which: () => false }), 'none');
  assert.equal(detectEngine({ platform: 'linux', env: { OPENAI_API_KEY: 'k' }, which: () => false }), 'openai');
  assert.equal(detectEngine({ platform: 'linux', env: {}, which: (b) => b === 'edge-tts' }), 'edge');
  assert.deepEqual(Object.keys(ENGINES), ['openai', 'edge', 'system', 'none']);

  const dir = mkdtempSync(join(tmpdir(), 'faircraft-voices-'));
  const tts = createTts({ voiceDir: dir, engine: 'none', voiceTag: 'ru-RU', fs: fsImpl, log: () => {} });
  const r = await tts.speak('привет');
  assert.deepEqual({ played: r.played, via: r.via }, { played: false, via: 'silent' });
  assert.equal(tts.stats.silent, 1);
  assert.throws(() => tts.setEngine('marbles'), /неизвестный движок/);
});

test('библиотека клипов: импорт чужих файлов и подбор по языку/интенту', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faircraft-voices-lib-'));
  const inbox = join(dir, 'inbox', 'ru');
  mkdirSync(inbox, { recursive: true });
  // маленький валидный wav — «голос от актёра»
  const pcm = Buffer.alloc(200, 1);
  const header = Buffer.concat([
    Buffer.from('RIFF'), uint32(36 + pcm.length), Buffer.from('WAVEfmt '), uint32(16),
    uint16(1), uint16(1), uint32(8000), uint32(16000), uint16(2), uint16(16),
    Buffer.from('data'), uint32(pcm.length),
  ]);
  writeFileSync(join(inbox, 'greet.wav'), Buffer.concat([header, pcm]));
  writeFileSync(join(inbox, 'greet.txt'), 'Привет, я тестовый актёр.');

  const voices = join(dir, 'voices');
  execFileSync(process.execPath, [join(HERE, '..', 'scripts', 'import-voices.js'), '--from', join(dir, 'inbox'), '--voice-dir', voices], { stdio: 'pipe' });

  const manifest = JSON.parse(readFileSync(join(voices, 'manifest.json'), 'utf8'));
  assert.equal(manifest.lines.length, 1, JSON.stringify(manifest.lines));
  assert.equal(manifest.lines[0].id, 'greet');
  assert.equal(manifest.lines[0].lang, 'ru');
  assert.equal(manifest.lines[0].text, 'Привет, я тестовый актёр.');
  assert.ok(manifest.lines[0].bytes > 44, 'размер файла не записан');
  assert.ok(existsSync(join(voices, 'ru', 'greet.wav')), 'файл не скопирован в voices/ru/');

  const tts = createTts({ voiceDir: voices, engine: 'none', voiceTag: 'ru-RU', fs: fsImpl, log: () => {} });
  const clip = tts.lib.pick('привет я анди', { intent: 'greet', lang: 'ru' });
  assert.ok(clip, 'клип не подобран');
  assert.equal(clip.line.id, 'greet');
  // повторный импорт не плодит дубликаты
  execFileSync(process.execPath, [join(HERE, '..', 'scripts', 'import-voices.js'), '--from', join(dir, 'inbox'), '--voice-dir', voices], { stdio: 'pipe' });
  const again = JSON.parse(readFileSync(join(voices, 'manifest.json'), 'utf8'));
  assert.equal(again.lines.length, 1, 'дубли при повторном импорте');
});

test('агент говорит вслух: реплика идёт и в чат, и в озвучку', async () => {
  const spoken = [];
  const world = new SimpleWorld();
  const bot = createFakeBot({ world });
  const fakeTts = { speak: async (text, ctx) => { spoken.push({ text, ...ctx }); return { played: true, via: 'synth' }; } };
  const stack = createStack({
    world, bot, name: 'voice', log: () => {}, version: '1.21.6', search: false,
    transport: async () => ({ text: 'копаю камень\n!status' }),
    tts: {},
  });
  stack.agent.tts = fakeTts;

  await stack.agent.handle('что делаешь?');
  assert.ok(spoken.length >= 1, 'озвучка не вызвана');
  assert.match(spoken[0].text, /копаю/);
  assert.equal(spoken[0].lang, 'ru');
  assert.ok(stack.report().voice.language === 'ru');
  assert.ok(stack.report().voice.tts.engine, 'в отчёте нет движка озвучки');
});

test('make-voices dry: план озвучки без сети и без бинарников', () => {
  const dir = mkdtempSync(join(tmpdir(), 'faircraft-voices-dry-'));
  writeFileSync(join(dir, 'phrases.json'), JSON.stringify({
    version: 1,
    lines: { ru: { greet: 'Привет, я {name}.', found: 'О, это {block}.' } },
  }));
  execFileSync(process.execPath, [join(HERE, '..', 'scripts', 'make-voices.js'), '--engine', 'dry', '--lang', 'ru', '--voice-dir', dir, '--name', 'andy'], { stdio: 'pipe' });
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const greet = m.lines.find((l) => l.id === 'greet');
  const found = m.lines.find((l) => l.id === 'found');
  assert.equal(greet.file, 'ru/greet.mp3', 'строка без переменных должна ждать генерации файла');
  assert.equal(found.file, null, 'строка с {block} синтезируется на лету');
  assert.deepEqual(found.vars, ['block']);
  assert.ok(m.engines.openai.includes('ключ'), 'в манифесте нет подсказок по движкам');
});

function uint32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }
function uint16(n) { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }
