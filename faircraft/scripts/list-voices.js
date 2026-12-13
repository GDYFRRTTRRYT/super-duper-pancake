#!/usr/bin/env node
/** что уже озвучено, а чего не хватает */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectEngine } from '../src/tts.js';
import { LANGS } from '../src/i18n.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const voiceDir = process.argv.includes('--voice-dir') ? process.argv[process.argv.indexOf('--voice-dir') + 1] : join(ROOT, 'voices');
const manifest = existsSync(join(voiceDir, 'manifest.json')) ? JSON.parse(readFileSync(join(voiceDir, 'manifest.json'), 'utf8')) : { lines: [] };
const phrases = existsSync(join(voiceDir, 'phrases.json')) ? JSON.parse(readFileSync(join(voiceDir, 'phrases.json'), 'utf8')) : { lines: {} };

console.log(`каталог: ${voiceDir} · движок сейчас: ${detectEngine()}`);
for (const lang of Object.keys(LANGS)) {
  const want = Object.keys(phrases.lines?.[lang] ?? {});
  const onDisk = (l) => l.file && existsSync(join(voiceDir, l.file));
  const have = manifest.lines.filter((l) => l.lang === lang && onDisk(l));
  const planned = manifest.lines.filter((l) => l.lang === lang && l.file && !onDisk(l));
  const onTheFly = manifest.lines.filter((l) => l.lang === lang && !l.file);
  const inManifest = new Set(manifest.lines.filter((l) => l.lang === lang).map((l) => l.id));
  const missing = want.filter((id) => !inManifest.has(id));
  const bytes = have.reduce((a, l) => a + (statSync(join(voiceDir, l.file)).size ?? 0), 0);
  console.log(`  ${lang} (${LANGS[lang].name}): файлов ${have.length}/${want.length}, ждут генерации ${planned.length}, на синтез на лету ${onTheFly.length}${missing.length ? `, нет в манифесте ${missing.length}` : ''}, ${(bytes / 1024).toFixed(0)} КБ`);
  if (missing.length) console.log(`     нет в манифесте: ${missing.join(', ')}`);
  if (planned.length) console.log(`     сгенерируй: npm run voices:make -- --lang ${lang} --engine <openai|edge|system>`);
}
