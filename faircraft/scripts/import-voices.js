#!/usr/bin/env node
/**
 * Импорт чужой озвучки в voices/manifest.json — чтобы файл мог положить кто угодно:
 * актёр, друг, твой любимый TTS, чей-то набор из Discord.
 *
 *   node scripts/import-voices.js                          # сканирует voices/inbox/
 *   node scripts/import-voices.js --from /path/to/wavs --lang ru --move
 *   node scripts/import-voices.js --from pack.json --json  # чужой манифест (JSON со списком lines)
 *
 * Ожидаемая структура в папке:
 *   voices/inbox/ru/greet.mp3        + опционально  voices/inbox/ru/greet.txt (текст реплики)
 *   voices/inbox/manifest.json       — свой манифест-пакет (см. voices/README.md)
 * Файлы копируются в voices/<lang>/<id>.<ext>, дубликаты не перетираются (unless --force).
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, renameSync, readdirSync, statSync } from 'node:fs';
import { join, basename, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AUDIO_EXT, loadManifest } from '../src/tts.js';
import { normalizeLanguage } from '../src/i18n.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const args = process.argv.slice(2);
const opt = (name, def = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined && !args[i + 1].startsWith('--') ? args[i + 1] : (args.includes(`--${name}`) ? true : def);
};

const voiceDir = opt('voice-dir', join(ROOT, 'voices'));
const from = opt('from', join(voiceDir, 'inbox'));
const manifestFile = join(voiceDir, 'manifest.json');
const asJson = args.includes('--json');
const move = args.includes('--move');
const force = args.includes('--force');
const hintLang = typeof opt('lang') === 'string' ? normalizeLanguage(opt('lang'), 'en') : null;
const fsImpl = { existsSync, readdirSync, readFileSync, writeFileSync, statSync };

const manifest = loadManifest(fsImpl, manifestFile);
manifest.lines ??= [];
let added = 0; let updated = 0; let skipped = 0; const problems = [];

const upsert = (entry) => {
  const at = manifest.lines.findIndex((l) => l.id === entry.id && l.lang === entry.lang);
  if (at < 0) { manifest.lines.push(entry); added++; return 'added'; }
  if (!force) { skipped++; return 'skipped'; }
  manifest.lines[at] = { ...manifest.lines[at], ...entry };
  updated++;
  return 'updated';
};

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (AUDIO_EXT.includes(extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

if (asJson) {
  // чужой манифест: [{ id, lang, file, text, intent?, emotion?, by? }]
  const pack = JSON.parse(readFileSync(from, 'utf8'));
  const lines = Array.isArray(pack) ? pack : (pack.lines ?? []);
  for (const l of lines) {
    if (!l?.id) { problems.push(`без id: ${JSON.stringify(l).slice(0, 60)}`); continue; }
    const lang = normalizeLanguage(l.lang ?? hintLang ?? 'en', 'en');
    const src = l.file ? (existsSync(l.file) ? l.file : join(dirname(from), l.file)) : null;
    const rel = src ? join(lang, `${l.id}${extname(src) || '.mp3'}`) : (l.file ?? null);
    if (src && rel) {
      const dst = join(voiceDir, rel);
      if (!existsSync(dirname(dst))) mkdirSync(dirname(dst), { recursive: true });
      if (existsSync(dst) && !force) skipped++;
      else copyFileSync(src, dst);
    }
    const res = upsert({ id: l.id, lang, voiceTag: l.voiceTag ?? null, text: l.text ?? null, vars: l.vars ?? [], intent: l.intent ?? [l.id], emotion: l.emotion ?? 'neutral', file: rel, by: l.by ?? `import:${basename(from)}`, bytes: src && existsSync(src) ? statSync(src).size : null });
    if (res !== 'skipped') console.log(`  ${res}: ${lang}/${l.id}`);
  }
} else {
  const files = walk(from);
  if (!files.length) console.log(`в ${from} нет аудио (${AUDIO_EXT.join(', ')}) — положи файлы вида voices/inbox/<lang>/<id>.mp3 (+ <id>.txt с текстом)`);
  for (const p of files) {
    const dirLang = normalizeLanguage(basename(dirname(p)), hintLang ?? 'en');
    const lang = hintLang ?? (dirLang !== 'en' || basename(dirname(p)).toLowerCase() === 'en' ? dirLang : 'en');
    const id = basename(p, extname(p.name ?? p));
    const txtFile = p.replace(new RegExp(`${extname(p)}$`), '.txt');
    const rel = join(lang, `${id}${extname(p)}`);
    const dst = join(voiceDir, rel);
    if (existsSync(dst) && !force) { skipped++; console.log(`  есть такое: ${rel} (--force перезапишет)`); continue; }
    if (!existsSync(dirname(dst))) mkdirSync(dirname(dst), { recursive: true });
    if (move) renameSync(p, dst); else copyFileSync(p, dst);
    const known = manifest.lines.find((l) => l.id === id && l.lang === lang);
    upsert({
      id, lang, file: rel,
      voiceTag: known?.voiceTag ?? null,
      text: existsSync(txtFile) ? String(readFileSync(txtFile, 'utf8')).trim() : (known?.text ?? null),
      vars: known?.vars ?? [],
      intent: known?.intent ?? [id],
      emotion: known?.emotion ?? 'neutral',
      by: `imported:${basename(p)}`,
      bytes: statSync(dst).size,
    });
    console.log(`  ✓ ${rel}${existsSync(txtFile) ? ' (+текст)' : ''}`);
  }
}

manifest.updatedAt = new Date().toISOString();
manifest.lines.sort((a, b) => (a.lang === b.lang ? a.id.localeCompare(b.id) : a.lang.localeCompare(b.lang)));
if (!existsSync(voiceDir)) mkdirSync(voiceDir, { recursive: true });
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));

console.log(`\nдобавлено ${added}, обновлено ${updated}, пропущено ${skipped}${problems.length ? ` · проблем ${problems.length}` : ''}`);
console.log(`манифест: ${manifestFile} (${manifest.lines.length} строк)`);
if (problems.length) for (const p of problems) console.log('  ! ' + p);
