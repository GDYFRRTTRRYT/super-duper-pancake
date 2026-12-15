#!/usr/bin/env node
/** docs/HELP.md — сгенерирован из src/help/*.js, чтобы не расходился с кодом */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configGuide } from '../src/help/guide.js';
import { PROVIDERS } from '../src/help/providers.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const docs = join(ROOT, 'docs');
mkdirSync(docs, { recursive: true });
for (const lang of ['ru', 'en']) {
  const head = `<!-- сгенерировано: npm run docs:help (${PROVIDERS.length} сервисов) — не правь руками -->\n\n`;
  writeFileSync(join(docs, lang === 'ru' ? 'HELP.md' : `HELP.${lang}.md`), head + configGuide({ lang }) + '\n');
  console.log(`docs/${lang === 'ru' ? 'HELP.md' : `HELP.${lang}.md`} готов (${configGuide({ lang }).length} символов)`);
}
