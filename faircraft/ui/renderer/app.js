/* faircraft UI — общий код для браузера и Electron.
   В Electron window.faircraft.invoke() идёт через IPC, в браузере — fetch('/api/…'). */

const bridge = typeof window !== 'undefined' && window.faircraft && window.faircraft.transport === 'ipc' ? window.faircraft : null;

async function api(method, path, body) {
  try {
    if (bridge?.invoke) return await bridge.invoke(method, path, body);
    const res = await fetch(`/api${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: String(err.message ?? err) };
  }
}

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const hidden = (node, yes) => node.classList.toggle('hidden', Boolean(yes));

const COLORS = {
  stone: '#7e7f87', cobblestone: '#6f6f6f', deepslate: '#4a4a52', dirt: '#8b6148', grass_block: '#5d9c3f',
  oak_log: '#6b4f2a', planks: '#b8945f', iron_ore: '#a8a8a8', coal_ore: '#3a3a3a', diamond_ore: '#4fe0d0',
  gold_ore: '#e6c14a', redstone_ore: '#a83232', lapis_ore: '#2d5fc0', copper_ore: '#c07a4a',
  torch: '#f0b64a', water: '#3a6fd8', lava: '#e07a1a', obsidian: '#241f33', glass: '#bfe6ff',
  sand: '#dcd0a0', gravel: '#8d8d8d', snow: '#f2f7fb', ice: '#a9d8f0', bedrock: '#2b2b2b',
  crafting_table: '#9a7b4f', furnace: '#6b6b6b', chest: '#8a6a3a', pointed_dripstone: '#c8d8e0',
  wheat: '#cbbf57', farmland: '#6b4a33', fence: '#a98c5f', unknown: '#808080',
};
const color = (n) => COLORS[String(n).replace(/^minecraft:/, '')] ?? '#7a7f88';

let state = null;
let holo = { cells: [], frames: [] };
let blueprint = null;
let view = 'voxel';
let rotation = 0;
let lastThought = '';

/* ── чат ───────────────────────────────────────────────────────────── */
function sayLine(kind, text, extra = '') {
  const box = $('log');
  const line = el('div', `msg ${kind}`);
  line.appendChild(el('span', 'who', kind === 'me' ? 'ты' : kind === 'sys' ? 'система' : kind === 'sec' ? '2-й ИИ' : 'агент'));
  line.appendChild(el('span', 'txt', text));
  if (extra) line.appendChild(el('span', 'meta', extra));
  box.appendChild(line);
  box.scrollTop = box.scrollHeight;
  return line;
}

async function sendText(text, asGoal = false) {
  if (!text.trim()) return;
  sayLine('me', text);
  const r = asGoal
    ? await api('POST', '/goal', { text, maxIterations: Number($('max-iter').value) || 8 })
    : await api('POST', '/chat', { text });
  if (!r.ok) { sayLine('sys', `ошибка: ${r.error ?? 'нет ответа'}`); return; }
  if (asGoal) {
    for (const line of r.history ?? []) sayLine('act', line);
    sayLine('sys', `итог: ${r.outcome}`);
  } else if (r.text) sayLine('say', r.text);
  for (const res of r.results ?? []) {
    sayLine(res.ok ? 'act' : 'deny', `${res.name ?? ''} ${res.ok ? '✓' : '✗ ' + (res.code ?? res.reason ?? '')}`.trim(), res.reason ?? '');
  }
  if (r.mode === 'secondary') sayLine('sec', `вторичный интеллект: ${r.secondary?.outcome ?? ''} · шагов ${r.secondary?.did?.length ?? 0}`, (r.secondary?.did ?? []).slice(-2).join('; '));
  await refresh();
}

/* ── голограмма ────────────────────────────────────────────────────── */
function project(x, y, z, origin, rot) {
  const dx = x - origin.x; const dz = z - origin.z; const dy = y - origin.y;
  const r = rot % 4;
  const [a, b] = [[dx, dz], [dz, -dx], [-dx, -dz], [-dz, dx]][r];
  const tile = 22;
  return { sx: (a - b) * tile, sy: (a + b) * tile * 0.55 - dy * 17 };
}

function drawVoxel() {
  const cv = $('holo-canvas');
  const ctx = cv.getContext('2d');
  const W = cv.width; const H = cv.height;
  ctx.fillStyle = '#0b0f14';
  ctx.fillRect(0, 0, W, H);
  const grid = el0();
  ctx.strokeStyle = '#182430';
  ctx.lineWidth = 1;
  for (let i = -10; i <= 10; i++) {
    const a = project(i, 0, -10, grid, rotation); const b = project(i, 0, 10, grid, rotation);
    line(ctx, W / 2 + a.sx, H / 2 + a.sy, W / 2 + b.sx, H / 2 + b.sy);
    const c = project(-10, 0, i, grid, rotation); const d = project(10, 0, i, grid, rotation);
    line(ctx, W / 2 + c.sx, H / 2 + c.sy, W / 2 + d.sx, H / 2 + d.sy);
  }
  const items = [
    ...holo.cells.map((c) => ({ ...c, ghost: false })),
    ...(blueprint?.cells ?? []).map((c) => ({ ...c, name: c.item, conf: 1, ghost: true })),
  ].map((c) => { const p = project(c.x, c.y, c.z, grid, rotation); return { ...c, ...p }; })
    .sort((a, b) => (a.sy - a.sx) - (b.sy - b.sx));
  for (const c of items) {
    const x = W / 2 + c.sx; const y = H / 2 + c.sy;
    if (x < -40 || x > W + 40 || y < -40 || y > H + 40) continue;
    cube(ctx, x, y, 11, color(c.name), c.ghost, c.conf ?? 1);
  }
  // сам агент
  const me = project(grid.x, grid.y, grid.z, grid, rotation);
  ctx.fillStyle = '#f7d64a';
  ctx.beginPath(); ctx.arc(W / 2 + me.sx, H / 2 + me.sy - 4, 4, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#89b4fa';
  ctx.fillRect(W / 2 + me.sx - 4, H / 2 + me.sy, 8, 10);
  function el0() { return state?.position?.feet ? { x: Math.floor(state.position.feet.x), y: Math.floor(state.position.feet.y), z: Math.floor(state.position.feet.z) } : { x: 0, y: 64, z: 0 }; }
}

function cube(ctx, x, y, s, fill, ghost, conf) {
  const a = [[0, -s], [s, -s * 0.5], [s, s * 0.5], [0, s], [-s, s * 0.5], [-s, -s * 0.5]];
  ctx.beginPath();
  ctx.moveTo(x + a[0][0], y + a[0][1]);
  for (let i = 1; i < 6; i++) ctx.lineTo(x + a[i][0], y + a[i][1]);
  ctx.closePath();
  if (ghost) {
    ctx.setLineDash([3, 3]); ctx.strokeStyle = fill; ctx.lineWidth = 1.4; ctx.globalAlpha = 0.85; ctx.stroke(); ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    return;
  }
  ctx.fillStyle = fill; ctx.globalAlpha = 0.35 + 0.65 * Math.min(1, conf); ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = 'rgba(0,0,0,.5)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x, y - s); ctx.lineTo(x + s, y - s * 0.5); ctx.lineTo(x, y); ctx.lineTo(x - s, y - s * 0.5); ctx.closePath();
  ctx.fillStyle = 'rgba(255,255,255,.13)'; ctx.fill();
}
function line(ctx, a, b, c, d) { ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c, d); ctx.stroke(); }

function showAscii() {
  const frames = holo.frames ?? [];
  const f = frames[rotation % Math.max(1, frames.length)]?.layers ?? [];
  $('holo-ascii').textContent = f.join('\n\n') || 'нет данных: агент ещё ничего не видел';
}

function showBlueprint() {
  const bp = blueprint;
  if (!bp) { $('holo-ascii').textContent = 'выбери чертёж и нажми «показать»'; return; }
  const lines = [`${bp.name}: ${bp.cells.length} клеток`, 'нужно: ' + (bp.need ?? []).map((n) => `${n.item}×${n.count}`).join(' ')];
  lines.push('', bp.hologram);
  if (bp.queue) lines.push('', `очередь установки: ${bp.queue.place} блоков · не хватает: ${(bp.queue.gather ?? []).map((g) => `${g.item}×${g.missing}`).join(' ') || 'нет'}`);
  if (bp.diff) lines.push(`в мире стоит: ${bp.diff.placed}/${bp.diff.total} (${Math.round((bp.diff.progress ?? 0) * 100)}%)`);
  if (bp.executed?.length) lines.push('', 'построено:', ...bp.executed.slice(0, 12).map((e) => ` ${e.x},${e.y},${e.z} ${e.item} ${e.ok ? '✓' : '✗ ' + (e.code ?? e.skipped ?? '')}`));
  $('holo-ascii').textContent = lines.join('\n');
}

function renderHolo() {
  hidden($('holo-canvas'), view !== 'voxel');
  hidden($('holo-ascii'), view === 'voxel');
  if (view === 'voxel') drawVoxel();
  else if (view === 'ascii') showAscii();
  else showBlueprint();
}

/* ── помощь ────────────────────────────────────────────────────────── */
let providers = [];
async function loadHelp() {
  const h = await api('GET', '/help');
  if (!h.ok) { $('where-card').textContent = h.error; return; }
  providers = h.providers ?? [];
  const box = $('providers');
  box.innerHTML = '';
  for (const x of providers) {
    const b = el('button', `prov-btn kind-${x.kind}${x.needsKey ? '' : ' nokey'}`, x.name);
    b.title = `${x.id} · ${x.kind} · ключ: ${x.needsKey ? 'нужен' : 'не нужен'}\n${x.keyPage}`;
    b.onclick = () => showWhere(x.id);
    box.appendChild(b);
  }
  if (!$('where-card').textContent) showWhere(providers.find((x) => x.kind === 'local')?.id ?? 'openai');
}

async function showWhere(id) {
  const r = await api('GET', `/help/where?q=${encodeURIComponent(id)}`);
  const c = r.card;
  const box = $('where-card');
  if (!c?.ok) { box.textContent = r.error ?? 'нет данных'; return; }
  box.innerHTML = '';
  box.appendChild(el('h5', null, `${c.name} — где на сайте лежит ключ`));
  box.appendChild(el('div', 'path', c.path));
  const ol = el('ol');
  for (const s of c.steps ?? []) ol.appendChild(el('li', null, s));
  box.appendChild(ol);
  const kv = el('div', 'kv');
  for (const [k, v] of [['страница ключа', c.keyPage], ['base URL', c.baseUrl], ['env', c.keyEnv], ['auth', c.auth], ['OpenAI-совместимый', c.compatible ? 'да' : 'нет'], ['models', c.modelList ? `${(c.baseUrl || '').replace(/\/$/, '')}${c.modelList}` : '—'], ['проверка', c.verify]]) {
    const row = el('div', 'kvr'); row.appendChild(el('b', null, k));
    const val = el('span', null, String(v ?? '—'));
    if (String(v).startsWith('http')) { const a = el('a', null, String(v)); a.href = v; a.target = '_blank'; a.rel = 'noopener'; val.replaceChildren(a); }
    row.appendChild(val); kv.appendChild(row);
  }
  box.appendChild(kv);
  if ((c.pitfalls ?? []).length) {
    box.appendChild(el('h6', null, 'что обычно ломается'));
    const ul = el('ul'); for (const t of c.pitfalls) ul.appendChild(el('li', 'warn', t));
    box.appendChild(ul);
  }
  const cfg = el('details'); cfg.appendChild(el('summary', null, 'готовый конфиг (profile JSON)'));
  cfg.appendChild(el('pre', 'code', JSON.stringify(c.config, null, 2)));
  box.appendChild(cfg);
}

async function runDoctor() {
  $('doctor-box').textContent = 'проверяю: env → DNS → TCP → TLS → /models → ответ модели…';
  const r = await api('POST', '/help/doctor', { provider: $('help-search').value.trim() || 'ollama' });
  $('doctor-box').textContent = r.text ?? (r.error ? `врач недоступен: ${r.error}` : JSON.stringify(r, null, 2));
  $('doctor-box').classList.toggle('bad', r.passed === false);
}

async function readSite() {
  const url = $('site-url').value.trim();
  if (!url) { $('doctor-box').textContent = 'впиши адрес страницы разработчика'; return; }
  $('doctor-box').textContent = 'читаю страницу…';
  const r = await api('POST', '/help/site', { url });
  const head = `${r.via === 'bundle' ? 'сайт не читается → встроенная справка' : r.via === 'live' ? 'страница прочитана' : 'не удалось'} · ${r.url ?? url}`;
  const notes = (r.notes ?? []).map((n) => `  ! ${n}`).join('\n');
  const pass = (r.passages ?? []).map((x, i) => `${i + 1}. ${x.text}`).join('\n');
  const facts = r.facts ? [
    r.facts.baseUrls?.length ? `base URL: ${r.facts.baseUrls.slice(0, 3).join(', ')}` : '',
    r.facts.keyPages?.length ? `страницы ключей: ${r.facts.keyPages.slice(0, 3).join(', ')}` : '',
    r.facts.paths?.length ? `пути: ${r.facts.paths.slice(0, 5).join(', ')}` : '',
    r.facts.modelIds?.length ? `модели: ${r.facts.modelIds.slice(0, 6).join(', ')}` : '',
  ].filter(Boolean).join('\n') : '';
  $('doctor-box').textContent = [head, notes, pass ? `\nчто нашёл по теме:\n${pass}` : '', facts ? `\nфакты из разметки:\n${facts}` : '', r.confidence != null ? `\nуверенность: ${(r.confidence * 100).toFixed(0)}%` : ''].filter(Boolean).join('\n');
}

async function runTriage() {
  const text = $('triage-input').value.trim();
  const r = await api('POST', '/help/triage', { text });
  const out = (r.matches ?? []).map((m) => `✗ ${m.title}\n   почему: ${m.why}\n   делать: ${m.do.join(' → ')}`).join('\n\n');
  $('triage-box').textContent = out || r.hint || 'вставь текст ошибки';
}

/* ── боковые панели ────────────────────────────────────────────────── */
function renderSide() {
  if (!state) return;
  $('chip-version').textContent = `${state.version?.resolved ?? '?'}${state.version?.newerThanDataset ? ' (данные ближайшей)' : ''}`;
  $('chip-version').title = state.version?.note ?? '';
  $('chip-brain').textContent = state.brain?.online ? 'мозг: онлайн' : 'мозг: офлайн';
  $('chip-brain').classList.toggle('bad', !state.brain?.online);
  $('chip-risk').textContent = `риск ${state.hazards?.score ?? 0}`;
  $('chip-risk').classList.toggle('bad', (state.hazards?.score ?? 0) > 5);
  $('sub').textContent = `${state.name} · ${state.languageName ?? state.language} · гейт честности · ${state.version?.requested ?? ''} → ${state.version?.resolved ?? ''}`;
  $('foot-state').textContent = `клеток в памяти: ${state.holo?.cells ?? 0} · реплик: ${state.voice?.corpus ?? 0} · аптайм ${Math.round(state.uptimeMs / 1000)} с`;
  $('foot-version').textContent = `мозг ${state.brain?.speed?.tokensPerSecond ? state.brain.speed.tokensPerSecond.toFixed(1) + ' ток/с' : '—'} · уклонений: ${state.secondary?.dodges ?? 0}`;

  $('brain-box').textContent = JSON.stringify({ online: state.brain?.online, offline: state.offline, stats: state.brain?.stats, speed: state.brain?.speed, errors: (state.brain?.errors ?? []).slice(-2) }, null, 1);
  $('second-box').textContent = typeof state.secondary === 'string' ? state.secondary : JSON.stringify({ ...state.secondary, lastThoughts: undefined }, null, 1);
  $('haz-box').textContent = JSON.stringify({ score: state.hazards?.score, reflex: state.hazards?.reflex, list: state.hazards?.list }, null, 1);
  const refusals = state.refusals ?? [];
  const gateLines = refusals.length
    ? `отказов: ${state.gate?.denied ?? refusals.length} · последние\n` +
      refusals.slice(-8).reverse().map((r) => `✗ ${r.code}${r.cheat ? ` (${r.cheat})` : ''}: ${r.raw || r.action || ''}\n   ${r.reason}`).join('\n')
    : `${JSON.stringify(state.gate, null, 1)}\n\nотказов не было — гейт ничего не перехватывал`;
  $('gate-box').textContent = gateLines;
  $('voice-box').textContent = JSON.stringify(state.voice, null, 1);
  $('corpus-note').textContent = `${state.voice?.corpus ?? 0} уникальных строк на языке ${state.language} · клипов в библиотеке: ${state.voice?.library ?? 0}`;
  hidden($('second-on'), !state.secondary || typeof state.secondary === 'string');
  $('second-on').checked = state.secondary?.enabled !== false;
  $('think-on').checked = state.secondary?.hazards !== false ? true : $('think-on').checked;
  const inv = $('inv'); inv.innerHTML = '';
  for (const i of state.inventory ?? []) { const c = el('span', 'item', `${i.name} ×${i.count}`); c.style.borderColor = color(i.name); inv.appendChild(c); }
}

/* ── цикл обновления ───────────────────────────────────────────────── */
async function refresh(withHolo = true) {
  const s = await api('GET', '/state');
  if (s.ok) { state = s; renderSide(); syncSettings(); }
  if (withHolo) {
    const h = await api('GET', '/holo?levels=3&span=6&turns=4');
    if (h.ok) { holo = h; renderHolo(); }
    const t = await api('GET', '/thoughts');
    if (t.ok) renderThoughts(t.thoughts ?? []);
    const a = await api('GET', '/actions');
    if (a.ok) renderActions(a);
  }
}

function renderThoughts(list) {
  const box = $('thoughts');
  box.innerHTML = '';
  for (const t of list.slice(-4).reverse()) {
    const line = el('div', 'thought', `💭 ${t.text}`);
    if (t.text === lastThought) line.classList.add('dim');
    box.appendChild(line);
  }
  if (list.length) lastThought = list[list.length - 1].text;
}

function renderActions(a) {
  const box = $('actions');
  box.innerHTML = '';
  for (const t of (a.trace ?? []).slice(-14).reverse()) {
    box.appendChild(el('div', t.ok === false ? 'act-line deny' : 'act-line', `${t.name ?? ''} ${t.code ?? ''} ${t.note ?? ''}`.trim()));
  }
  for (const l of (a.chat ?? []).slice(-6).reverse()) box.appendChild(el('div', 'act-line chatline', l));
}

function syncSettings() {
  const sel = $('language');
  if (sel.options.length !== (state.languages ?? []).length) {
    sel.innerHTML = '';
    for (const l of state.languages ?? []) sel.appendChild(new Option(l, l));
  }
  sel.value = state.language;
  if (state.offline?.policy) $('offline-policy').value = state.offline.policy;
  const st = state.settings ?? {};
  if ('secondaryEnabled' in st) $('second-on').checked = Boolean(st.secondaryEnabled);
  if ('thinkAloud' in st) $('think-on').checked = Boolean(st.thinkAloud);
  if ('hazardsEnabled' in st) $('haz-on').checked = Boolean(st.hazardsEnabled);
  if (st.ttsEngine) $('tts-engine').value = st.ttsEngine;
}

async function setSetting(patch) {
  const r = await api('POST', '/settings', patch);
  if (r.ok && r.state) { state = r.state; renderSide(); }
  return r;
}

/* ── события ───────────────────────────────────────────────────────── */
function bind() {
  $('send').onclick = () => { const v = $('say').value; $('say').value = ''; sendText(v, false); };
  $('goal').onclick = () => { const v = $('say').value; $('say').value = ''; sendText(v, true); };
  $('say').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('send').click(); } };
  $('clear').onclick = () => { $('log').innerHTML = ''; };
  for (const b of document.querySelectorAll('.quick button')) b.onclick = () => { $('say').value = b.dataset.say; $('send').click(); };

  for (const tab of document.querySelectorAll('.holo-toolbar .tab')) {
    tab.onclick = () => {
      view = tab.dataset.view;
      document.querySelectorAll('.holo-toolbar .tab').forEach((t) => t.classList.toggle('on', t === tab));
      renderHolo();
    };
  }
  for (const tab of document.querySelectorAll('.side .tab')) {
    tab.onclick = () => {
      const pane = tab.dataset.pane;
      document.querySelectorAll('.side .tab').forEach((t) => t.classList.toggle('on', t === tab));
      for (const id of ['mind', 'danger', 'gate', 'voice', 'help']) hidden($(`pane-${id}`), id !== pane);
      if (pane === 'help' && !providers.length) loadHelp();
    };
  }
  $('rot').oninput = (e) => { rotation = Number(e.target.value) % 4; renderHolo(); };
  $('bp-show').onclick = async () => {
    blueprint = null;
    const r = await api('POST', '/holo/blueprint', { name: $('blueprint').value, size: Number($('bp-size').value) || 5 });
    if (r.ok) { blueprint = r; view = 'blueprint'; document.querySelectorAll('.holo-toolbar .tab').forEach((t) => t.classList.toggle('on', t.dataset.view === 'blueprint')); renderHolo(); }
  };
  $('bp-build').onclick = async () => {
    sayLine('sys', `строю ${$('blueprint').value} по чертежу…`);
    const r = await api('POST', '/holo/blueprint', { name: $('blueprint').value, size: Number($('bp-size').value) || 5, build: true });
    if (r.ok) { blueprint = r; view = 'blueprint'; renderHolo(); sayLine('act', `поставлено ${r.executed?.filter((e) => e.ok).length ?? 0} блоков`); }
    await refresh(false);
  };
  $('second-on').onchange = (e) => setSetting({ secondaryEnabled: e.target.checked });
  $('think-on').onchange = (e) => setSetting({ thinkAloud: e.target.checked });
  $('haz-on').onchange = (e) => setSetting({ hazardsEnabled: e.target.checked });
  $('language').onchange = (e) => setSetting({ language: e.target.value }).then(loadHelp);
  $('offline-policy').onchange = (e) => setSetting({ offlinePolicy: e.target.value });
  $('tts-engine').onchange = (e) => setSetting({ ttsEngine: e.target.value });

  $('simulate-icicle').onclick = () => sendText('!status', false).then(() => api('POST', '/chat', { text: 'модель: надо ли уходить от сосульки?' }));
  $('run-doctor').onclick = runDoctor;
  $('read-site').onclick = readSite;
  $('triage-input').onkeydown = (e) => { if (e.key === 'Enter') runTriage(); };
  $('help-search').onkeydown = (e) => { if (e.key === 'Enter') showWhere($('help-search').value.trim() || 'openai'); };
  $('voice-say').onclick = () => { lastThought && api('POST', '/speak', { text: lastThought, intent: 'think' }); };

  if (bridge?.on) bridge.on('event', (e) => { if (e?.type === 'chat') sayLine('act', JSON.stringify(e.data).slice(0, 160)); refresh(false); });
  else if (window.EventSource && /^https?:$/.test(location.protocol)) {
    const es = new EventSource('/api/events');
    es.onmessage = () => {};
    for (const t of ['chat', 'goal', 'settings', 'blueprint']) es.addEventListener(t, (ev) => {
      try { const d = JSON.parse(ev.data); sayLine('sys', `${t}: ${JSON.stringify(d).slice(0, 120)}`); } catch { /* ignore */ }
      refresh(false);
    });
  }
}

async function boot() {
  bind();
  await refresh();
  const sel = $('blueprint');
  for (const name of (state?.blueprints) ?? ['shelter', 'hut', 'staircase', 'bridge', 'tunnel', 'farm', 'portal', 'storage']) sel.appendChild(new Option(name, name));
  loadHelp();
  setInterval(() => refresh(true), 4000);
  sayLine('sys', 'faircraft на связи. Спрашивай «добудь X», «построй нору», или жми «Цель целиком».');
  sayLine('sys', 'Если основной мозг недоступен — работает второй ИИ: увороты от опасностей, чертежи и 24 000+ реплик.');
}

if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', boot);
