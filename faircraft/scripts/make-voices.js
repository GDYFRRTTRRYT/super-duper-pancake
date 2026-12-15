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

/**
 * --corpus:.materialize тысячи реплик из генератора src/brain/corpus.js.
 * Реплики не «выдуманы»: это те же шаблоны, которыми вторичный интеллект думает вслух,
 * поэтому фразы из библиотеки звучат так же, как поведение агента в игре.
 *
 *   node scripts/make-voices.js --corpus --total 10000
 *   node scripts/make-voices.js --corpus --langs ru,en --total 6000 --max-kb 4000
 *   node scripts/make-voices.js --corpus --engine edge   # и сразу синтезировать аудио
 */
if (opt('corpus')) {
  const { expandAll, corpusSize, INTENTS } = await import('../src/brain/corpus.js');
  const total = Math.max(100, Number(opt('total', 10000)) || 10000);
  const maxKb = Math.max(64, Number(opt('max-kb', 9000)) || 9000);
  const langsWanted = String(opt('langs', 'ru,en,de,uk,tr')).split(',').map((l) => normalizeLanguage(l.trim(), 'en'));
  const pools = Object.fromEntries(langsWanted.map((l) => [l, corpusSize(l)]));
  const poolSum = Object.values(pools).reduce((a, b) => a + b, 0) || 1;
  const synth = engine !== 'dry' && engine !== 'none' && ENGINES[engine];

  const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0);
  const build = (scale) => langsWanted.map((lang) => {
    const want = Math.max(1, Math.round(total * (pools[lang] / poolSum) * scale));
    const buckets = INTENTS.map((intent) => ({ intent, lines: expandAll(lang, intent, { cap: 1e6 }) }));
    const avail = buckets.reduce((a, b) => a + b.lines.length, 0);
    const take = Math.min(want, avail);
    // пропорционально размеру пула интенции, остатки — кругово: так «10 000 реплик»
    // означают ровно 10 000 записей, а не «по 1000 на интенцию, сколько есть»
    const counts = new Map(); const frac = [];
    for (const b of buckets) {
      const exact = take * (b.lines.length / Math.max(1, avail));
      const n = Math.min(b.lines.length, Math.floor(exact));
      counts.set(b.intent, n); frac.push({ intent: b.intent, rest: exact - n });
    }
    for (const f of frac.sort((a, b) => b.rest - a.rest)) {
      if (sum(counts) >= take) break;
      const b = buckets.find((x) => x.intent === f.intent);
      if (counts.get(b.intent) < b.lines.length) counts.set(b.intent, counts.get(b.intent) + 1);
    }
    const out = [];
    for (const b of buckets) for (const t of b.lines.slice(0, counts.get(b.intent))) out.push({ text: t, intent: b.intent });
    let round = 0;
    while (out.length < take) {
      let grew = false;
      for (const b of buckets) {
        if (out.length >= take) break;
        const at = counts.get(b.intent) + round;
        if (at < b.lines.length) { out.push({ text: b.lines[at], intent: b.intent }); counts.set(b.intent, at + 1); grew = true; }
      }
      round++; if (!grew) break;
    }
    return { lang, lines: out.map((l, i) => ({ id: `${lang}-${l.intent}-${String(i + 1).padStart(4, '0')}`, text: l.text, intent: l.intent, lang })) };
  });

  let scale = 1; let parts = build(scale); let bytes = 0;
  for (let tryN = 0; tryN < 8; tryN++) {
    bytes = JSON.stringify(parts).length;
    if (bytes <= maxKb * 1024) break;
    scale = Math.max(0.02, scale * (maxKb * 1024) / bytes * 0.92);
    parts = build(scale);
  }

  phrases.version = 2;
  phrases.corpus ??= {};
  phrases.corpusNote = 'сгенерировано из src/brain/corpus.js: node scripts/make-voices.js --corpus --total 10000';
  for (const { lang, lines } of parts) phrases.corpus[lang] = lines.map((l) => ({ id: l.id, text: l.text, intent: l.intent }));
  writeFileSync(phrasesFile, JSON.stringify(phrases, null, 2) + '\n');

  const manifestFilePre = join(voiceDir, 'manifest.json');
  const mf = existsSync(manifestFilePre) ? JSON.parse(readFileSync(manifestFilePre, 'utf8')) : { version: 2, lines: [] };
  // предыдущие генерации (--corpus) заменяем целиком, руками написанные/импортированные оставляем
  const handwritten = (mf.lines ?? []).filter((l) => !String(l.by ?? '').startsWith('corpus') && l.by !== 'planned');
  const corpusLines = [];
  let synthesized = 0;
  for (const { lang, lines } of parts) {
    const i18n = createI18n({ language: lang });
    for (const l of lines) {
      const entry = {
        id: l.id, lang, voiceTag: i18n.voiceTag, text: l.text, intent: [l.intent],
        emotion: l.intent === 'danger' || l.intent === 'dodge' ? 'alert' : l.intent === 'done' ? 'pleased' : 'neutral',
        file: `${lang}/${l.id}.${ext}`, by: `corpus:${engine}`,
      };
      if (synth) {
        try {
          const tts = ttsByLang.get(lang) ?? createTts({ voiceDir, language: lang, voiceTag: i18n.voiceTag, engine, speakModel: opt('speak-model', null) });
          ttsByLang.set(lang, tts);
          const r = await tts.synth(l.text, { id: l.id, intent: l.intent, force });
          entry.rendered = Boolean(r?.ok); if (r?.ok) synthesized++;
        } catch { entry.rendered = false; }
      }
      corpusLines.push(entry);
    }
  }
  mf.version = 2;
  mf.lines = [...handwritten, ...corpusLines];
  mf.updatedAt = new Date().toISOString();
  mf.engines = Object.fromEntries(Object.entries(ENGINES).map(([k, v]) => [k, v.needs]));
  mf.corpus = {
    requested: total, written: corpusLines.length, scale: Math.round(scale * 100) / 100,
    perLang: Object.fromEntries(parts.map((p) => [p.lang, p.lines.length])),
    pools, poolTotal: poolSum, sizeKb: Math.round(JSON.stringify(mf).length / 1024), synthesized,
    generator: 'src/brain/corpus.js · intents: ' + INTENTS.join(', '),
  };
  writeFileSync(manifestFilePre, JSON.stringify(mf, null, 1) + '\n');
  console.log(`реплик: ${corpusLines.length} из запрошенных ${total} (${Math.round(scale * 100)}% плана, лимит ${maxKb} КБ, файл ${mf.corpus.sizeKb} КБ, пул ${poolSum})`);
  for (const [lang, n] of Object.entries(mf.corpus.perLang)) console.log(`  ${lang}: ${n} (пул ${pools[lang]})`);
  console.log(synth ? `синтезировано аудио: ${synthesized} движком ${engine}` : `аudio не синтезировано (движок ${engine}); готовь аудио: node scripts/make-voices.js --corpus --engine edge --total ${total}`);
  console.log(`файлы: ${phrasesFile} · ${manifestFilePre}`);
  process.exit(0);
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
