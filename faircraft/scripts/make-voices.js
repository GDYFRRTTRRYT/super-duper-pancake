#!/usr/bin/env node
/**
 * Генерация папки озвучки: voices/<lang>/<id>.<ext> + voices/manifest.json.
 *
 *   node scripts/make-voices.js --lang ru,en --engine auto
 *   node scripts/make-voices.js --engine dry              # только манифест, без аудио (работает офлайн)
 *   node scripts/make-voices.js --lang de --engine openai --speak-model openai/gpt-4o-mini-tts/echo
 *   node scripts/make-voices.js --engine edge --voice-tag de-DE
 *
 * Движки: openai (OpenAI-совместимый /audio/speech), edge (edge-tts), system (say/espeak-ng),
 * dry — записывает план в манифест, чтобы аудио сделал кто-то другой (или на другой машине).
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createTts, detectEngine, ENGINES } from '../src/tts.js';
import { normalizeLanguage, createI18n } from '../src/i18n.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const args = process.argv.slice(2);
const opt = (name, def = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined && !args[i + 1].startsWith('--') ? args[i + 1] : (args.includes(`--${name}`) ? true : def);
};

const voiceDir = opt('voice-dir', join(ROOT, 'voices'));
const phrasesFile = opt('phrases', join(voiceDir, 'phrases.json'));
const langs = String(opt('lang', process.env.FAIRCRAFT_LANGUAGE ?? 'ru,en')).split(',').map((l) => normalizeLanguage(l.trim(), 'en'));
const engineWanted = opt('engine', 'auto');
const engine = engineWanted === 'auto' ? detectEngine() : String(engineWanted);
const name = String(opt('name', 'andy'));
const force = args.includes('--force');
const ext = String(opt('ext', engine === 'system' ? 'wav' : 'mp3'));

if (!existsSync(phrasesFile)) {
  console.error(`нет файла фраз: ${phrasesFile}`);
  process.exit(1);
}
const phrases = JSON.parse(readFileSync(phrasesFile, 'utf8'));
if (!ENGINES[engine] && engine !== 'dry') {
  console.error(`неизвестный движок «${engine}». Есть: ${Object.keys(ENGINES).join(', ')} (плюс dry — только план)`);
  process.exit(1);
}

const manifestFile = join(voiceDir, 'manifest.json');
const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')) : { version: 1, lines: [] };
manifest.lines ??= [];
manifest.updatedAt = new Date().toISOString();
manifest.engines = Object.fromEntries(Object.entries(ENGINES).map(([k, v]) => [k, v.needs]));
manifest.defaultLangs = langs;

let made = 0; let planned = 0; let skipped = 0;
const ttsByLang = new Map();

for (const lang of langs) {
  const i18n = createI18n({ language: lang });
  const lines = phrases.lines?.[lang] ?? {};
  if (!Object.keys(lines).length) { console.log(`${lang}: нет фраз в phrases.json, пропускаю`); continue; }

  for (const [id, template] of Object.entries(lines)) {
    const vars = [...String(template).matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    const concrete = String(template).replace(/\{name\}/g, name);
    const file = join(lang, `${id}.${ext}`);
    const target = join(voiceDir, file);

    const entry = {
      id, lang, voiceTag: i18n.voiceTag, text: template, vars,
      intent: [id, ...(phrases.by_intent?.[id] ?? [])],
      emotion: id === 'danger' ? 'alarm' : id === 'found' ? 'joy' : 'neutral',
      file: vars.some((v) => v !== 'name') ? null : file,
      by: engine === 'dry' ? 'planned' : `synth:${engine}`,
    };

    const upsert = () => {
      const at = manifest.lines.findIndex((l) => l.id === id && l.lang === lang);
      if (at >= 0) manifest.lines[at] = { ...manifest.lines[at], ...entry };
      else manifest.lines.push(entry);
    };

    if (!entry.file) {
      upsert();
      planned++;
      continue; // строка с переменными ({block}, {item}) — её синтезируют на лету
    }
    if (existsSync(target) && !force) { skipped++; upsert(); continue; }

    if (engine === 'dry' || engine === 'none') {
      upsert();
      planned++;
      continue;
    }

    if (!ttsByLang.has(lang)) {
      ttsByLang.set(lang, createTts({ voiceDir, language: lang, voiceTag: i18n.voiceTag, engine, speakModel: opt('speak-model', null), baseUrl: opt('base-url', undefined), apiKey: opt('key', undefined) }));
    }
    const tts = ttsByLang.get(lang);
    try {
      if (!existsSync(join(voiceDir, lang))) mkdirSync(join(voiceDir, lang), { recursive: true });
      const got = await tts.synth(concrete);
      if (got && existsSync(got) && got !== target) writeFileSync(target, readFileSync(got));
      if (engine === 'system' && !existsSync(target)) {
        // системный движок говорит, но не пишет файл — просим его же сохранить
        console.log(`  ${lang}/${id}: системный движок не пишет файл; используй --engine edge или --engine openai для записи`);
        planned++;
        continue;
      }
      entry.durationMs = entry.durationMs ?? null;
      upsert();
      made++;
      console.log(`  ✓ ${file}`);
    } catch (err) {
      console.error(`  ✗ ${lang}/${id}: ${err.message}`);
    }
  }
}

if (!existsSync(voiceDir)) mkdirSync(voiceDir, { recursive: true });
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));

console.log(`\nдвижок: ${engine} · языки: ${langs.join(', ')} · готово ${made}, запланировано ${planned}, уже было ${skipped}`);
console.log(`манифест: ${manifestFile}`);
if (engine === 'dry' || engine === 'none') {
  console.log('аудио не синтезировано (dry/нет движка). Варианты: npm run voices:make -- --engine edge · --engine openai --key $OPENAI_API_KEY · положи готовые файлы в voices/inbox/ и запусти npm run voices:import');
}
