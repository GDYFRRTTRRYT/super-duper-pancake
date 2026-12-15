/**
 * Озвучка (как `speak_model` в mindcraft) + библиотека готовых реплик в папке `voices/`.
 *
 * Два источника звука, по приоритету:
 *  1. записанные клипы из `voices/manifest.json` — их может сделать и положить кто угодно
 *     (см. scripts/import-voices.js и voices/README.md): игрок, актёр, твой TTS;
 *  2. синтез на лету: openai-tts (`{base}/audio/speech`), `edge-tts`, системный `say`/`espeak-ng`.
 *
 * Очередь одна (как в mindcraft/src/agent/speak.js): реплики не накладываются друг на друга,
 * лишние сбрасываются, при недоступном движке — тихий no-op (агент не падает и не спамит).
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, basename, extname } from 'node:path';

export const AUDIO_EXT = ['.mp3', '.ogg', '.wav', '.m4a', '.opus', '.flac'];

export const ENGINES = {
  openai: { needs: 'OpenAI-совместимый TTS (baseUrl + ключ)', binary: null },
  edge: { needs: 'python -m pip install edge-tts', binary: 'edge-tts' },
  system: { needs: 'macOS: say · Linux: espeak-ng/espeak · Windows: PowerShell', binary: null },
  none: { needs: 'озвучка выключена', binary: null },
};

const SYS_VOICE = {
  darwin: { cmd: 'say', args: (tag) => (tag ? ['-v', '?'] : []), text: (t) => ['-v', '[en]', t] },
  linux: { cmd: 'espeak-ng', args: (tag) => ['-v', tag || 'en'], text: (t) => [t] },
  win32: { cmd: 'powershell', args: () => ['-NoProfile', '-Command'], text: (t) => [`Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('${t.replace(/'/g, "''")}')`] },
};

import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createI18n } from './i18n.js';

const exists = (binary) => {
  try { execSync(`command -v ${binary}`, { stdio: 'ignore' }); return true; } catch { return false; }
};

/** какой движок реально доступен прямо сейчас */
export function detectEngine({ platform = globalThis.process?.platform, env = globalThis.process?.env ?? {}, which } = {}) {
  const probe = which ?? exists;
  if (env.OPENAI_API_KEY || env.LLM_API_KEY) return 'openai';
  if (probe('edge-tts')) return 'edge';
  if (platform === 'darwin' && probe('say')) return 'system';
  if (probe('espeak-ng') || probe('espeak')) return 'system';
  if (platform === 'win32' && probe('powershell')) return 'system';
  return 'none';
}

/**
 * @param {{voiceDir?:string, language?:string, voiceTag?:string, engine?:string,
 *          speakModel?:string, baseUrl?:string, apiKey?:string, fetchImpl?:function,
 *          playImpl?:function, log?:function, cacheAudio?:boolean, maxQueue?:number}} opts
 */
export function createTts(opts = {}) {
  const {
    voiceDir = 'voices',
    // язык важнее тега: createTts({language:'ru'}) обязан говорить по-русски (как выбор языка в mindcraft)
    voiceTag = opts.language ? createI18n({ language: opts.language }).voiceTag : 'en-US',
    engine = 'auto',
    speakModel = null,            // «openai/tts-1/echo» — формат как в mindcraft
    baseUrl = process.env.TTS_BASE_URL ?? process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1',
    apiKey = process.env.OPENAI_API_KEY ?? process.env.TTS_API_KEY,
    fetchImpl = globalThis.fetch,
    playImpl = null,
    execImpl = null,
    log = () => {},
    cacheAudio = true,
    maxQueue = 8,
    fs = { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync },
  } = opts;

  const manifestFile = join(voiceDir, 'manifest.json');
  const cacheDir = join(voiceDir, 'cache');
  const stats = { requested: 0, fromLibrary: 0, synthesized: 0, played: 0, silent: 0, dropped: 0, errors: 0 };

  let chosen = engine === 'auto' ? detectEngine() : engine;
  if (chosen === 'auto') chosen = 'none';
  if (chosen === 'openai' && !apiKey && !fetchImpl) { log(`озвучка: openai без ключа → движок выключен`); chosen = 'none'; }

  const safeFile = (f) => { try { return join(voiceDir, f); } catch { return null; } };

  const lib = {
    path: manifestFile,
    data: loadManifest(fs, manifestFile),
    /** подбор клипа по языку/интенту/тексту; вернуть {file, line} или null */
    pick(text, { intent = null, lang = null } = {}) {
      const want = (lang ?? voiceTag ?? '').split('-')[0].toLowerCase();
      const words = tokenize(text);
      let best = null; let bestScore = 0;
      for (const line of this.data.lines ?? []) {
        if (line.file && !fs.existsSync(join(voiceDir, line.file))) continue;
        if (!line.file) continue;
        let score = 0;
        if ((line.lang ?? want) === want) score += 2; else score -= 3;
        if (intent && (line.intent ?? []).includes(intent)) score += 3;
        const lw = new Set(tokenize(line.text ?? ''));
        for (const w of words) if (lw.has(w)) score += 1;
        if (score > bestScore) { bestScore = score; best = line; }
      }
      return bestScore >= 2 ? { line: best, file: join(voiceDir, best.file) } : null;
    },
    /** та же логика, но без требования аудио-файла: для субтитров и_UI_ при engine=none */
    pickText(text, { intent = null, lang = null, seed = 0 } = {}) {
      const want = (lang ?? voiceTag ?? '').split('-')[0].toLowerCase();
      const words = tokenize(text);
      let best = null; let bestScore = 0;
      for (const line of this.data.lines ?? []) {
        let score = 0;
        if ((line.lang ?? want) === want) score += 2; else score -= 3;
        if (intent && (line.intent ?? []).includes(intent)) score += 3;
        const lw = new Set(tokenize(line.text ?? ''));
        for (const w of words) if (lw.has(w)) score += 1;
        if (score > bestScore) { bestScore = score; best = line; }
      }
      if (bestScore < 2 && (this.data.lines ?? []).length) {
        // совпадений нет — берём строку того же языка по детерминированному смещению (без повторов подряд)
        const same = (this.data.lines ?? []).filter((l) => (l.lang ?? want) === want && l.intent?.[0] === (intent ?? l.intent?.[0]));
        const pool = same.length ? same : (this.data.lines ?? []);
        best = pool[Math.abs(seed) % pool.length] ?? null;
      }
      return best ? { line: best, file: best.file ? safeFile(best.file) : null } : null;
    },
    add(entry) {
      this.data.lines ??= [];
      const at = this.data.lines.findIndex((l) => l.id === entry.id && l.lang === entry.lang);
      if (at >= 0) this.data.lines[at] = { ...this.data.lines[at], ...entry };
      else this.data.lines.push(entry);
      this.save();
      return entry;
    },
    save() {
      try {
        if (!fs.existsSync(voiceDir)) fs.mkdirSync(voiceDir, { recursive: true });
        fs.writeFileSync(manifestFile, JSON.stringify(this.data, null, 2));
      } catch (err) { stats.errors++; log(`озвучка: манифест не записан (${err.message})`); }
    },
    list() { return this.data.lines ?? []; },
  };

  async function synthesize(text) {
    const id = createHash('sha1').update(`${chosen}|${voiceTag}|${text}`).digest('hex').slice(0, 16);
    const ext = chosen === 'edge' || chosen === 'openai' ? 'mp3' : 'wav';
    const file = join(cacheDir, `${id}.${ext}`);
    if (cacheAudio && fs.existsSync(file)) return file;

    if (chosen === 'openai') {
      const [prov, mdl, voice] = String(speakModel ?? 'openai/gpt-4o-mini-tts/alloy').split('/');
      const res = await (fetchImpl ?? globalThis.fetch)(`${String(baseUrl).replace(/\/$/, '')}/audio/speech`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({ model: mdl ?? 'gpt-4o-mini-tts', voice: voice ?? 'alloy', input: String(text).slice(0, 4000), response_format: 'mp3' }),
      });
      if (!res?.ok) throw new Error(`TTS HTTP ${res?.status ?? '?'}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(file, buf);
      return file;
    }

    if (chosen === 'edge') {
      if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
      const run = execImpl ?? ((cmd) => execSync(cmd, { stdio: 'ignore' }));
      run(`edge-tts --voice ${voiceTag} --text ${shellEscape(text)} --write-media ${JSON.stringify(file)}`);
      return file;
    }

    if (chosen === 'system') {
      const cfg = SYS_VOICE[globalThis.process?.platform] ?? SYS_VOICE.linux;
      const run = execImpl ?? ((cmd) => execSync(cmd, { stdio: 'ignore' }));
      run(`${cfg.cmd} ${cfg.args(voiceTag).map(shellEscape).join(' ')} ${shellEscape(Array.isArray(text) ? text.join(' ') : String(text).slice(0, 800))}`);
      return null; // системный движок говорит сам, файла нет
    }
    return null;
  }

  const queue = [];
  let speaking = false;

  async function drain() {
    if (speaking) return;
    speaking = true;
    while (queue.length) {
      const item = queue.shift();
      try {
        if (item.file && playImpl) await playImpl(item.file, item);
        stats.played++;
      } catch (err) {
        stats.errors++;
        log(`озвучка: не удалось воспроизвести (${err.message})`);
      }
    }
    speaking = false;
  }

  /**
   * Сказать вслух: сначала библиотека клипов, потом синтез.
   * @returns {Promise<{played:boolean, via:'library'|'synth'|'silent'|'dropped', file?:string, engine?:string, reason?:string}>}
   */
  async function speak(text, { intent = null, lang = null, immediate = false } = {}) {
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!clean) return { played: false, via: 'silent', reason: 'пустой текст' };
    stats.requested++;
    if (chosen === 'none') {
      // аудио нет, но библиотека реплик есть: отдаём текст как субтитр (UI показывает, очередь не растёт)
      const sub = lib.pickText(clean, { intent, lang, seed: stats.requested });
      stats.silent++;
      return sub?.line?.text
        ? { played: false, via: 'subtitle', text: sub.line.text, line: sub.line.id, intent, reason: 'озвучка выключена (engine none)' }
        : { played: false, via: 'silent', reason: 'озвучка выключена (engine none)' };
    }
    if (queue.length >= maxQueue) { stats.dropped++; return { played: false, via: 'dropped', reason: `очередь полна (${maxQueue})` }; }

    const clip = lib.pick(clean, { intent, lang });
    if (clip) {
      stats.fromLibrary++;
      queue.push({ text: clean, file: clip.file, line: clip.line?.id, intent });
      if (immediate) await drain(); else void drain();
      return { played: true, via: 'library', file: clip.file, line: clip.line?.id };
    }
    try {
      const file = await synthesize(clean);
      stats.synthesized++;
      queue.push({ text: clean, file, intent, synthesized: true });
      if (immediate) await drain(); else void drain();
      return { played: true, via: 'synth', file, engine: chosen };
    } catch (err) {
      stats.errors++;
      log(`озвучка: синтез недоступен (${err.message})`);
      return { played: false, via: 'silent', reason: err.message, engine: chosen };
    }
  }

  /** пакетная генерация клипов из voices/phrases.json (её зовёт npm run voices:make) */
  async function prewarm(entries, { force = false } = {}) {
    const out = [];
    for (const e of entries) {
      const target = join(voiceDir, e.file ?? `${e.lang}/${e.id}.mp3`);
      if (!force && fs.existsSync(target)) { out.push({ ...e, skipped: true }); continue; }
      try {
        const file = await synthesize(e.text);
        if (file && file !== target && cacheAudio) {
          if (!fs.existsSync(join(voiceDir, e.lang))) fs.mkdirSync(join(voiceDir, e.lang), { recursive: true });
          fs.writeFileSync(target, fs.readFileSync(file));
        }
        lib.add({ id: e.id, lang: e.lang, text: e.text, intent: e.intent ?? [], emotion: e.emotion ?? 'neutral', file: e.file ?? `${e.lang}/${e.id}.mp3`, by: `synth:${chosen}`, voiceTag });
        out.push({ ...e, ok: true, file: target });
      } catch (err) {
        out.push({ ...e, ok: false, reason: err.message });
      }
    }
    return out;
  }

  return {
    lib,
    speak,
    prewarm,
    synth: synthesize,
    get engine() { return chosen; },
    setEngine(name) { if (!ENGINES[name]) throw new Error(`неизвестный движок озвучки: ${name}`); chosen = name; return chosen; },
    stats,
    queueLength: () => queue.length,
    report() {
      return {
        engine: chosen, available: chosen !== 'none', voiceTag,
        needs: ENGINES[chosen]?.needs ?? chosen,
        library: (this.lib.data.lines ?? []).filter((l) => l.file).length,
        ...stats,
      };
    },
  };
}

export function loadManifest(fs, file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { version: 1, note: 'manifest создаётся скриптами voices:*', lines: [] }; }
}

export function scanVoiceDir(dir, { fs = { existsSync, readdirSync, readFileSync, statSync }, langFromPath = true } = {}) {
  const found = [];
  if (!fs.existsSync(dir)) return found;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) { found.push(...scanVoiceDir(p, { fs, langFromPath })); continue; }
    if (!AUDIO_EXT.includes(extname(entry.name).toLowerCase())) continue;
    const txt = p.replace(new RegExp(`${extname(entry.name)}$`), '.txt');
    const lang = langFromPath ? basename(dir).split(/[-_]/)[0].toLowerCase() : null;
    found.push({
      id: basename(entry.name, extname(entry.name)),
      lang,
      file: p,
      text: fs.existsSync(txt) ? String(fs.readFileSync(txt, 'utf8')).trim() : null,
      bytes: fs.statSync(p).size,
    });
  }
  return found;
}

function tokenize(t) {
  return [...new Set(String(t).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 2))];
}

function shellEscape(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}
