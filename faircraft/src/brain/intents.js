/**
 * Intents — детерминированный слой понимания (порт идеи golemkit/brains/intents:
 * «patterns → embeddings → local LLM → cloud LLM», работает и без LLM вообще).
 *
 * Нужен для двух вещей:
 *  1) когда мозг офлайн, агент не молчит и не спамит ошибками, а делает простые
 *     запросы («копай железо», «иди за мной», «собери 8 булыжника»);
 *  2) снять с LLM рутину — дешёвые команды не тратят токены.
 */

/** @typedef {{intent:string, confidence:number, slots:Record<string,any>, layer:string, matched:string}} Decision */

const NUM = /^(?:\d{1,4}|[одн]+[а-я]*|two|three|four|five|eight|ten)$/i;
const WORD_NUM = { один: 1, два: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function quantity(text) {
  const m = String(text).match(/(\d{1,4})/);
  if (m) return Math.min(998, Number(m[1]));
  for (const [w, n] of Object.entries(WORD_NUM)) if (new RegExp(`\\b${w}\\b`, 'i').test(text)) return n;
  return 1;
}

const ITEMS = [
  ['iron_ore', /желез|iron/i], ['diamond_ore', /алмаз|diamond/i], ['coal_ore', /уг|coal/i],
  ['cobblestone', /булыж|кашку|камень|cobble|stone/i], ['oak_log', /брев|дерев|wood|log/i],
  ['dirt', /земл|dirt/i], ['sand', /песк|sand/i], ['gravel', /гравий|gravel/i],
  ['torch', /факел|torch/i], ['planks', /доск|plank/i], ['stick', /палк|stick/i],
];

function itemOf(text) {
  for (const [name, re] of ITEMS) if (re.test(text)) return name;
  return null;
}

const PATTERNS = [
  { intent: 'follow', re: /(иди|следуй|идём|за\s+мной|follow|come)/i, conf: 0.92 },
  { intent: 'stop', re: /(стоп|прекрати|остановись|stand down|stop)/i, conf: 0.95 },
  { intent: 'guard', re: /(охраняй|guard|стой\s+тут|защищай)/i, conf: 0.9 },
  { intent: 'goto', re: /(иди\s+к|пойдём\s+к|go\s+to|к\s+\-\d+)/i, slots: (t) => coords(t), conf: 0.85 },
  { intent: 'mine', re: /(копай|добы|добудь|mine|break|сломать)/i, slots: (t) => ({ item: itemOf(t), count: quantity(t) }), conf: 0.88 },
  { intent: 'collect', re: /(собери|на_collect|collect|принеси|принеси\s+\d+)/i, slots: (t) => ({ item: itemOf(t), count: quantity(t) }), conf: 0.8 },
  { intent: 'craft', re: /(скрафт|сделай|craft|собрать\s+из)/i, slots: (t) => ({ item: itemOf(t) }), conf: 0.85 },
  { intent: 'build', re: /(построй|поставь|build|place|стена|домик)/i, slots: (t) => ({ item: itemOf(t) }), conf: 0.8 },
  { intent: 'eat', re: /(поешь|ешь|eat|проголод)/i, conf: 0.9 },
  { intent: 'status', re: /(что\s+у\s+тебя|статус|status|inventory|инвентарь)/i, conf: 0.93 },
  { intent: 'look', re: /(посмотри|осмотрись|scan|осмотри)/i, conf: 0.82 },
  { intent: 'chat', re: /.?/, conf: 0.3 },
];

function coords(text) {
  const m = String(text).match(/-?\d+\s*[ ,]\s*-?\d+\s*[ ,]\s*-?\d+/);
  if (!m) return {};
  const [x, y, z] = m[0].split(/[ ,]+/).filter(Boolean).map(Number);
  return { x, y, z };
}

export function patternLayer(text) {
  for (const p of PATTERNS) {
    const m = p.re.exec(text);
    if (m) {
      return { intent: p.intent, confidence: p.conf, slots: p.slots ? p.slots(text) : {}, layer: 'patterns', matched: m[0]?.slice(0, 40) };
    }
  }
  return null;
}

/** дешёвая замена эмбеддингам: перекрытие слов (как в mindcraft без embedding-API) */
export function overlapLayer(text, examples) {
  const a = tokenize(text);
  let best = null;
  for (const ex of examples) {
    const b = tokenize(ex.text);
    const inter = [...a].filter((w) => b.has(w)).length;
    const score = inter / Math.max(1, Math.sqrt(a.size * b.size));
    if (!best || score > best.confidence) best = { intent: ex.intent, confidence: +(score * 1.4).toFixed(2), slots: ex.slots ?? {}, layer: 'overlap', matched: ex.text };
  }
  return best && best.confidence >= 0.35 ? { ...best, confidence: Math.min(0.75, best.confidence) } : null;
}

function tokenize(s) {
  return new Set(String(s).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 2));
}

/**
 * Конвейер. llmResolver вызывается только если дешёвые слои не уверены
 * и если мозг онлайн — иначе решение остаётся у patterns/overlap.
 */
export async function resolve(text, { examples = [], threshold = 0.6, llmResolver = null, brain = null } = {}) {
  const clean = String(text || '').replace(/^@\S+\s+/, '').replace(/^!/, '').trim();
  for (const layer of [() => patternLayer(clean), () => overlapLayer(clean, examples)]) {
    const d = layer();
    if (d && d.confidence >= threshold) return d;
  }
  if (llmResolver && (!brain || brain.online)) {
    const d = await llmResolver(clean);
    if (d) return { ...d, layer: 'llm' };
  }
  const fallback = patternLayer(clean);
  return fallback ? { ...fallback, lowConfidence: fallback.confidence < threshold } : { intent: 'unknown', confidence: 0, slots: {}, layer: 'none', matched: clean };
}
