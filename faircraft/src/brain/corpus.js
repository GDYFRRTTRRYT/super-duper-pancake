/**
 * Реплики: движок «мыслей вслух» и библиотеки фраз.
 *
 * Задача — чтобы агент на 60-й минуте офлайна не повторялся и не звучал как робот:
 * реплики собираются композиционно (шаблон × слоты × настроение × контекст), поэтому
 * корпус растёт до десятков тысяч уникальных строк без ручного переписывания.
 *
 *   corpusSize('ru')            → число уникальных строк, которые движок может выдать
 *   line('ru','mine', {vars})   → одна реплика (не повторяет последние N)
 *   thought('ru', ctx)          → «думаю вслух» для вторичного интеллекта
 *   expandAll('ru','mine')      → все строки интента (для npm run voices:make --corpus)
 *
 * Ничего из этого не влияет на решения агента: реплики — это вывод, а не план.
 */

import { createHash } from 'node:crypto';

/** детерминированный PRNG: одинаковый вход → одинаковая реплика (тестируемо) */
function rng(seed) {
  let h = 2166136261 >>> 0;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => { h += 0x6d2b79f5; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hash = (s) => createHash('sha1').update(String(s)).digest('hex').slice(0, 8);

/** общие слоты: чем больше вариантов, тем больше уникальных строк */
const SLOT = {
  ru: {
    block: ['камень', 'булыжник', 'землю', 'глубинный сланец', 'андезит', 'гранит', 'диорит', 'песок', 'гравий', 'глину', 'мох', 'обсидиан', 'грязь', 'лёд', 'снег'],
    ore: ['углежку', 'железную руду', 'золотую руду', 'алмазную руду', 'изумрудную руду', 'лазурит', 'редстоун', 'кварц', 'медную руду', 'никелиевую руду'],
    item: ['кирку', 'топор', 'меч', 'лом', 'нагрудник', 'штаны', 'ботинки', 'верстак', 'печь', 'сундук', 'факелы', 'ведёрко', 'лестницу', 'двери', 'кровать'],
    place: ['пещеру', 'шахту', 'нору', 'плато', 'овраг', 'берег лавы', 'край обрыва', 'лес', 'равнину', 'руины', 'минимум угля'],
    tool: ['деревянной киркой', 'каменной киркой', 'железной киркой', 'алмазной киркой', 'топором', 'лопатой', 'руками'],
    mob: ['крипер', 'скелет', 'зомби', 'паук', 'фантом', 'эндермен', 'разрушитель', 'стей', 'зомби-свинья', 'блейз'],
    reason: ['инструмент не тот', 'блок не видно', 'слишком далеко', 'над головой потолок', 'нужен присед', 'нет топлива', 'нужна печь', 'не хватает досок', 'руда под камнем', 'нужно ведро воды'],
    mood: ['спокойно', 'осторожно', 'быстро', 'внимательно', 'методично', 'без спешки'],
    step: ['собрать уголь', 'поставить печь', 'сделать лесенку', 'поставить факел', 'проверить опоры', 'вырыть нору', 'обойти край', 'спуститься на уровень ниже', 'разобрать завал', 'найти воду'],
    time: ['ночь', 'рассвет', 'полдень', 'закат', 'глубокая ночь'],
    num: ['два', 'три', 'четыре', 'восемь', 'двенадцать', 'шестнадцать'],
    a: ['обход', 'спуск лесенкой', 'крафт на верстаке', 'этот слой', 'шахту', 'печку', 'факелы', 'укрытие', 'ночной привал'],
    b: ['железо', 'алмазы', 'укрытие', 'лестница', 'мост', 'плавка', 'склад', 'портал'],
    task: ['собрать руду', 'построить нору', 'сварганить кирку', 'дойти до уровня 12', 'осветить туннель'],
  },
  en: {
    block: ['stone', 'cobblestone', 'dirt', 'deepslate', 'andesite', 'granite', 'diorite', 'sand', 'gravel', 'clay', 'moss', 'obsidian', 'mud', 'ice', 'snow'],
    ore: ['coal ore', 'iron ore', 'gold ore', 'diamond ore', 'emerald ore', 'lapis', 'redstone', 'quartz', 'copper ore', 'netherite'],
    item: ['pickaxe', 'axe', 'sword', 'helmet', 'chestplate', 'leggings', 'boots', 'crafting table', 'furnace', 'chest', 'torches', 'bucket', 'ladder', 'door', 'bed'],
    place: ['a cave', 'a shaft', 'a burrow', 'a plateau', 'a ravine', 'the lava shore', 'the ledge', 'a forest', 'a plain', 'ruins'],
    tool: ['a wooden pickaxe', 'a stone one', 'an iron pickaxe', 'a diamond pickaxe', 'an axe', 'a shovel', 'bare hands'],
    mob: ['creeper', 'skeleton', 'zombie', 'spider', 'phantom', 'enderman', 'ravager', 'stray', 'blaze', 'breeze'],
    reason: ['wrong tool', 'block not visible', 'out of reach', 'ceiling above', 'need to crouch', 'no fuel', 'need a furnace', 'short on planks'],
    mood: ['calmly', 'carefully', 'quickly', 'watchfully', 'methodically', 'without rushing'],
    step: ['tool first', 'coal first', 'furnace first', 'torch first', 'then a ladder', 'shelter first'],
    time: ['night', 'dawn', 'noon', 'dusk', 'deep night'],
    num: ['two', 'three', 'four', 'eight', 'twelve', 'sixteen'],
    a: ['pickaxe', 'shaft', 'night', 'crafting', 'detour', 'descent', 'torch', 'furnace'],
    b: ['iron', 'diamonds', 'shelter', 'ladder', 'bridge', 'smelting', 'storage', 'portal'],
    task: ['collect ore', 'dig a burrow', 'craft a pickaxe', 'reach y=12', 'light the tunnel'],
  },
};

/**
 * Шаблоны по интентам. {slot} подставляется из SLOT, {a}/{b} — из контекста вызова.
 * Каждый шаблон сам по себе даёт десятки-сотни строк за счёт слотов.
 */
const T = {
  ru: {
    think: [
      'Думаю: {block} тут, но {reason} — {step}.', 'Проверяю вариант: {a} против {b}.',
      'План: {step}, потом {block} — примерно {num} шага.', 'Если {reason}, то обойду через {place}.',
      'Считаю: {a} быстрее, {b} безопаснее.', 'Ситуация: {time}, {mob} рядом — {mood}.',
      'Вывод: сначала {item}, иначе {block} не взять.', 'Гипотеза: руда ниже этого слоя — проверю лесенкой.',
      'Отсекаю вариант: {reason} — не лезу.', 'Ставлю цель: {b}, путь — через {a}.',
      'Перебираю {num} вариантов, лучший — {a}.', 'Память: {place} уже проверял, там был {block}.',
      'Риск низкий, если {step}.', 'Откладываю {b}: мешает {reason}.',
      'Ошибка: {reason}. Исправляю — {step}.', 'Запас: нужно ещё {num} блока {block} на {b}.',
      'Если не найду {ore}, проверю {place}.', 'Приоритет: {b}, потому что {reason}.',
    ],
    mine: [
      'Копаю {block} {tool}, {mood}.', '{block} берём — {num} блока хватит.',
      'Пробую {block} на прочность — потом {step}.', 'Убрал {block}, под ним {a}.',
      '{block} крепкий, работаю {mood}.', 'Рядом {block} — начинаю шахту.',
      'Убрано {num} блока: {block}. Дальше — {a}.', 'Копать {block} {tool} — быстрее всего.',
      'Обхожу {block}: {reason}.', 'Шахта: {step}, потом {block}.',
    ],
    found: [
      'Вижу {ore}! {num} блока, рядом {block}.', '{ore} — наконец-то, беру {mood}.',
      'Нашёл {ore} в {place}.', 'Это {ore}, копаю {tool}.', 'Цель на месте: {ore}.',
      'Целых {num} блоков {ore} — забираю {mood}.', 'Под {block} виднеется {ore}.',
    ],
    craft: [
      'Крафчу {item} — нужно {num} {block}.', '{item} собран, {step} следующий.',
      'Верстаю {item}, {mood}.', 'Из {a} получается {item}.',
    ],
    danger: [
      'Опасно: {mob} в {num} блока — {step}.', '{mob} рядом, ухожу в {place}.',
      'Над головой {block} — может упасть, обхожу.', 'Лава близко, {mood} отступаю.',
      'Сыпучий блок сверху: обвалит, не полезу.', 'Темно: {time}, ставлю факел.',
    ],
    dodge: [
      'Уворот: шаг в сторону, {block} над головой.', 'Отскок от {mob} — {mood}, потом снова.',
      'Не стою под колонной, обхожу {place}.', 'Прыжок не делал, иду лесенкой в {place}.',
      'Отхожу на {num} блока — {block} не достанет.', 'Ставлю {item} между собой и {mob}.',
    ],
    stuck: [
      'Застрял: {reason}, пробую {step}.', 'Этот путь не идёт ({reason}), меняю план.',
      'Не понимаю цель, прошу подсказку.', 'Тупик в {place}, разворачиваюсь.',
    ],
    done: [
      'Готово: {b}. Дальше — {a}.', 'Сделано {num} шагов, цель {b} закрыта.',
      '{item} в инвентаре, задача {b} выполнена.', 'Задача закрыта: {b}.',
    ],
    idle: [
      'Жду, пока мозг вернётся.', 'Стою тихо, goal не трогаю.', 'Пауза: основной мозг недоступен.',
      'Ничего не делаю, как настроено.', 'Ожидаю связи {mood}.',
    ],
    greet: [
      'Привет, я {a}. Играю честно.', 'На связи. Что строим?', 'Я тут, {mood} жду команду.',
    ],
    build: [
      'Ставлю {block} — строю {b}.', '{b}: блок {num} на месте.', 'По чертежу идёт {b}, слой {num}.',
      '{block} встал, {b} растёт.', '{b} почти готова — осталось {num} блока.', 'Проверяю геометрию: {block} там, где надо.',
    ],
    eat: [
      'Перекусываю: {a}.', 'Силы на исходе, ем.', 'Ем {a} — и дальше в {place}.',
    ],
  },
  en: {
    think: [
      'Thinking: {block} here but {reason} — {step}.', 'Comparing {a} against {b}.',
      'Plan: {step}, then {block} — about {num} steps.', 'If {reason}, I route through {place}.',
      'Cost: {a} is faster, {b} is safer.', 'Situation: {time}, {mob} close — {mood}.',
      'Conclusion: craft {item} first, otherwise {block} stays.', 'Guess: ore under {place}, checking with stairs.',
      'Cutting that branch: {reason}.', 'Target set: {b}, path via {a}.',
      'Trying {num} options, best is {a}.', 'Memory: checked {place}, there was {block}.',
      'Low risk if I {step} first.', 'Deferring {b}: {reason} blocks it.',
      'Mistake: {reason} — fixing: {step}.', 'Budget: {num} more blocks of {block} for {b}.',
      'If I cannot find {ore}, I check {place}.', 'Priority: {b}, because {reason}.',
    ],
    mine: [
      'Digging {block} with {tool}, {mood}.', 'Taking {block} — {num} blocks is enough.',
      'Testing {block}, then {step}.', 'Removed {block}, {a} behind it.',
      '{block} is tough, working {mood}.', '{block} nearby, starting a shaft in {place}.',
      '{num} blocks of {block} down, next: {a}.', 'Digging {block} with {tool} is fastest.',
      'Avoiding {block}: {reason}.', 'Shaft: {step}, then {block}.',
    ],
    found: [
      'I see {ore}! {num} blocks, {block} around.', '{ore} at last, taking it {mood}.',
      'Found {ore} in {place}.', 'That is {ore}, digging with {tool}.', 'Target confirmed: {ore}.',
      '{num} blocks of {ore} — taking it {mood}.', 'Under the {block} I can spot {ore}.',
    ],
    craft: [
      'Crafting {item} — need {num} {block}.', '{item} done, {step} next.',
      'Building {item} on the table, {mood}.', '{a} turns into {item}.',
    ],
    danger: [
      'Danger: {mob} within {num} blocks — {step}.', '{mob} close, falling back to {place}.',
      'Block above my head — might fall, going around.', 'Lava near, retreating {mood}.',
      'Falling block above: it would bury me.', 'Dark: {time}, placing a torch.',
    ],
    dodge: [
      'Dodge: sidestep, {block} overhead.', 'Bouncing off the {mob} — {mood}, then again.',
      'Not standing under the column, going round {place}.', 'No jump, stairs down into {place}.',
      'Backing off {num} blocks — {block} cannot reach me.', 'Placing {item} between me and the {mob}.',
    ],
    stuck: [
      'Stuck: {reason}, trying {step}.', 'That path fails ({reason}), changing plan.',
      'Goal unclear, asking for a hint.', 'Dead end in {place}, turning around.',
    ],
    done: ['Done: {b}. Next — {a}.', '{num} steps done, goal {b} closed.', '{item} in inventory, {b} complete.', 'Task closed: {b}.'],
    idle: ['Waiting for the brain to come back.', 'Standing quiet, goal untouched.', 'Paused: main brain offline.', 'Doing nothing, as configured.', 'Waiting {mood} for connection.'],
    greet: ['Hi, {a} here. Playing fair.', 'Online. What are we building?', 'Here, waiting {mood} for input.'],
    build: ['Placing {block} — building {b}.', '{b}: block {num} down.', 'Following the blueprint: {b}, layer {num}.', '{block} set, {b} grows.', '{b} almost done — {num} blocks left.', 'Geometry check: {block} sits right.'],
    eat: ['Snacking on {a}.', 'Low on strength, eating.', 'Eating {a}, then back to {place}.'],
  },
};

T.de = {
  think: ['Denke: {block} hier, aber {reason} — {step}.', 'Vergleiche {a} mit {b}.', 'Plan: {step}, dann {block}.', 'Wenn {reason}, gehe ich über {place}.', 'Lage: {time}, {mob} nah — {mood}.'],
  mine: ['Ich grabe {block} mit {tool}, {mood}.', '{block} nehme ich, {num} Blöcke reichen.', '{block} ist hart, ich arbeite {mood}.'],
  found: ['Ich sehe {ore}! {num} Blöcke.', '{ore} gefunden in {place}.', 'Ziel bestätigt: {ore}.'],
  craft: ['Ich baue {item} — brauche {num} {block}.', '{item} fertig, {step} als nächstes.'],
  danger: ['Gefahr: {mob} in {num} Blöcken — {step}.', '{mob} nah, ich gehe zu {place}.', 'Block über mir — könnte fallen.'],
  dodge: ['Ausweichen: Seitwärts, {block} über dem Kopf.', 'Kein Sprung, Treppe hinunter in {place}.'],
  stuck: ['Festgefahren: {reason}, versuche {step}.', 'Sackgasse in {place}, ich drehe um.'],
  done: ['Fertig: {b}. Weiter mit {a}.', '{num} Schritte, Ziel {b} erreicht.'],
  idle: ['Ich warte auf das Gehirn.', 'Pausiere: Hauptgehirn offline.', 'Tue nichts, wie eingestellt.'],
  build: ['Setze {block} — baue {b}.', '{b}: Block {num} sitzt.', 'Nach Bauplan: {b}, Ebene {num}.', '{block} gesetzt, {b} wächst.'],
  eat: ['Ich esse {a}.', 'Kraftlos, ich esse.'],
  greet: ['Hallo, {a} hier. Ich spiele fair.', 'Online. Was bauen wir?'],
};
T.uk = {
  think: ['Думаю: {block} тут, але {reason} — {step}.', 'Порівнюю {a} і {b}.', 'План на {num} кроків: {step}, потім {block}.', 'Якщо {reason}, обійду через {place}.', 'Ситуація: {time}, {mob} поруч — {mood}.'],
  mine: ['Копаю {block} {tool}, {mood}.', 'Беру {block} — {num} блока вистачить.', '{block} міцний, працюю {mood}.'],
  found: ['Бачу {ore}! {num} блоків.', 'Знайшов {ore} у {place}.', 'Ціль підтверджено: {ore}.'],
  craft: ['Крафчу {item} — треба {num} {block}.', '{item} готово, {step} наступний.'],
  danger: ['Небезпечно: {mob} у {num} блоків — {step}.', '{mob} поруч, відступаю до {place}.', 'Блок над головою — може впасти.'],
  dodge: ['Ухил: крок убік, {block} над головою.', 'Не стрибаю, іду сходами в {place}.'],
  stuck: ['Застряг: {reason}, пробую {step}.', 'Тупік у {place}, розвертаюсь.'],
  done: ['Готово: {b}. Далі — {a}.', '{num} кроків, ціль {b} виконано.'],
  idle: ['Чекаю, поки мозок повернеться.', 'Пауза: основний мозок недоступний.', 'Нічого не роблю, як налаштовано.'],
  build: ['Ставлю {block} — будую {b}.', '{b}: блок {num} на місці.', 'За кресленням: {b}, шар {num}.', '{block} ставлю, {b} росте.'],
  eat: ['Їм {a}.', 'Сил нема, їм.'],
  greet: ['Привіт, я {a}. Граю чесно.', 'На зв’язку. Що будуємо?'],
};
T.tr = {
  think: ['Düşünüyorum: {block} burada ama {reason} — {step}.', '{a} ile {b} karşılaştırıyorum.', 'Plan: {step}, sonra {block}.', '{reason} ise {place} üzerinden dolanırım.', 'Durum: {time}, {mob} yakın — {mood}.'],
  mine: ['{block} kazıyorum ({tool}), {mood}.', '{block} alıyorum — {num} blok yeter.'],
  found: ['{ore} görüyorum! {num} blok.', '{place} içinde {ore} buldum.'],
  craft: ['{item} üretiyorum — {num} {block} lazım.', '{item} bitti, sırada {step}.'],
  danger: ['Tehlike: {mob} {num} blok mesafede — {step}.', '{mob} yakın, {place} tarafına çekiliyorum.'],
  dodge: ['Kaçınma: yana adım, {block} tepede.', 'Zıplamıyorum, {place} altına merdiven yapıyorum.'],
  stuck: ['Takıldım: {reason}, {step} deniyorum.', '{place} çıkmaz, geri dönüyorum.'],
  done: ['Bitti: {b}. Sırada {a}.', '{num} adım, hedef {b} tamam.'],
  idle: ['Beynin dönmesini bekliyorum.', 'Duraklama: ana beyin çevrimdışı.', 'Ayarlandığı gibi hiçbir şey yapmıyorum.'],
  greet: ['Merhaba, ben {a}. Hilesiz oynarım.', 'Bağlandım. Ne inşa ediyoruz?'],
  build: ['{block} koyuyorum — {b} yapıyorum.', '{b}: blok {num} yerinde.', 'Plana göre: {b}, katman {num}.', '{block} kondu, {b} büyüyor.'],
  eat: ['{a} yiyorum.', 'Gücüm azaldı, yiyorum.'],
};
SLOT.de = { block: ['Stein', 'Bruchstein', 'Erde', 'Tiefenschiefer', 'Granit', 'Obsidian'], ore: ['Eisenerz', 'Kohle', 'Diamant', 'Gold', 'Redstone'], item: ['Spitzhacke', 'Axt', 'Schwert', 'Werkbank', 'Ofen', 'Fackeln'], place: ['eine Höhle', 'einen Schacht', 'einen Bau', 'ein Plateau', 'einen Graben'], tool: ['einer Holzspitzhacke', 'einer Steinspitzhacke', 'eiserne', 'Diamant'], mob: ['Creeper', 'Skelett', 'Zombie', 'Spinne', 'Enderman'], reason: ['falsches Werkzeug', 'außer Reichweite', 'Decke darüber', 'kein Brennstoff'], mood: ['ruhig', 'vorsichtig', 'zügig', 'aufmerksam'], step: ['Werkzeug zuerst', 'Kohle zuerst', 'Ofen zuerst', 'Leiter zuerst'], time: ['Nacht', 'Morgen', 'Mittag', 'Abend'], num: ['zwei', 'drei', 'vier', 'acht'], a: ['Spitzhacke', 'Schacht', 'Nacht', 'Werkbank'], b: ['Eisen', 'Diamant', 'Unterschlupf', 'Leiter'] };
SLOT.uk = { block: ['камінь', 'булыжник', 'землю', 'глибінний сланець', 'обсидіан', 'пісок'], ore: ['залізну руду', 'вугільну руду', 'алмазну руду', 'золоту руду', 'редстоун'], item: ['кирку', 'сокиру', 'меч', 'верстак', 'піч', 'смолоскипи'], place: ['печеру', 'шахту', 'нору', 'плато', 'яр'], tool: ['дерев’яною киркою', 'кам’яною', 'залізною', 'алмазною'], mob: ['крипер', 'скелет', 'зомбі', 'павук', 'ендермен'], reason: ['не той інструмент', 'надто далеко', 'стеля над головою', 'немає палива'], mood: ['спокійно', 'обережно', 'швидко', 'уважно'], step: ['спочатку інструмент', 'спочатку вугілля', 'спочатку піч', 'потім драбина'], time: ['ніч', 'світанок', 'полудень', 'захід'], num: ['два', 'три', 'чотири', 'вісім'], a: ['кирка', 'шахта', 'ніч', 'верстак'], b: ['залізо', 'алмази', 'нірка', 'драбина'] };
SLOT.tr = { block: ['taş', 'kırık taş', 'toprak', 'derin siyah kaya', 'obsidyen', 'kum'], ore: ['demir cevheri', 'kömür', 'elmas', 'altın', 'redstone'], item: ['kazma', 'balta', 'kılıç', 'tezgah', 'fırın', 'meşale'], place: ['bir mağara', 'bir ocak', 'bir delik', 'bir plateau', 'bir uçurum'], tool: ['tahta kazmayla', 'taş kazmayla', 'demir kazmayla', 'elmas kazmayla'], mob: ['creeper', 'iskelet', 'zombi', 'örümcek', 'enderman'], reason: ['alet yanlış', 'çok uzak', 'üstünde tavan', 'yakıt yok'], mood: ['sakin', 'dikkatli', 'hızlı', 'özenli'], step: ['önce alet', 'önce kömür', 'önce fırın', 'önce merdiven'], time: ['gece', 'şafak', 'öğle', 'akşam'], num: ['iki', 'üç', 'dört', 'sekiz'], a: ['kazma', 'ocak', 'gece', 'tezgah'], b: ['demir', 'elmas', 'barınak', 'merdiven'] };

/** id материала → слово в речь (чтобы «Ставлю dirt» не звучало как лог) */
export const MATERIAL_WORD = {
  ru: { dirt: 'землю', cobblestone: 'булыжник', stone: 'камень', planks: 'доски', oak_log: 'бревно', torch: 'факел', glass: 'стекло', obsidian: 'обсидиан', iron_ingot: 'железо', deepslate: 'сланец' },
  en: { dirt: 'dirt', cobblestone: 'cobblestone', stone: 'stone', planks: 'planks', oak_log: 'a log', torch: 'a torch', glass: 'glass', obsidian: 'obsidian', iron_ingot: 'iron', deepslate: 'deepslate' },
  de: { dirt: 'Erde', cobblestone: 'Bruchstein', stone: 'Stein', planks: 'Bretter', oak_log: 'Holz', torch: 'Fackel', glass: 'Glas', obsidian: 'Obsidian', iron_ingot: 'Eisen', deepslate: 'Tiefenschiefer' },
  uk: { dirt: 'землю', cobblestone: 'булийник', stone: 'камінь', planks: 'дошки', oak_log: 'колоду', torch: 'смолоскип', glass: 'скло', obsidian: 'обсидіан', iron_ingot: 'залізо', deepslate: 'сланець' },
  tr: { dirt: 'toprak', cobblestone: 'taş', stone: 'taş', planks: 'tahta', oak_log: 'kütük', torch: 'meşale', glass: 'cam', obsidian: 'obsidyen', iron_ingot: 'demir', deepslate: 'kaya' },
};
export const materialWord = (lang, id) => MATERIAL_WORD[lang]?.[id] ?? id;

/** сколько уникальных строк может выдать движок по языку */
export function corpusSize(lang = 'ru') {
  const t = T[lang] ?? T.ru;
  const slots = SLOT[lang] ?? SLOT.ru;
  const slotCount = (tpl) => {
    const used = [...tpl.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => slots[k]);
    let n = 1;
    for (const k of new Set(used)) n *= slots[k].length;
    return n;
  };
  return Object.values(t).reduce((sum, list) => sum + list.reduce((a, tpl) => a + slotCount(tpl), 0), 0);
}

/** все строки интента (для генерации библиотеки озвучки) */
export function expandAll(lang = 'ru', intent = null, { cap = 4000 } = {}) {
  const t = (T[lang] ?? T.ru)[intent] ?? null;
  if (!t) return Object.entries(T[lang] ?? T.ru).flatMap(([i, list]) => expandAll(lang, i, { cap }));
  const slots = SLOT[lang] ?? SLOT.ru;
  const out = new Set();
  for (const tpl of t) {
    const keys = [...new Set([...tpl.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => slots[k]))];
    const combos = keys.reduce((acc, k) => acc.flatMap((c) => slots[k].map((v) => ({ ...c, [k]: v }))), [{}]);
    for (const c of combos) {
      if (out.size >= cap) break;
      out.add(tpl.replace(/\{(\w+)\}/g, (_, k) => c[k] ?? `{${k}}`));
    }
  }
  return [...out];
}

/** одна реплика; recent — антиповтор последних строк (по хэшу) */
export function line(lang = 'ru', intent = 'think', ctx = {}, { recent = null, seed = null, cap = 120 } = {}) {
  const table = T[lang] ?? T.ru;
  const list = table[intent] ?? table.think;
  const slots = SLOT[lang] ?? SLOT.ru;
  const r = rng(seed ?? `${lang}|${intent}|${JSON.stringify(ctx)}|${recent?.size ?? 0}`);
  for (let attempt = 0; attempt < 12; attempt++) {
    const tpl = list[Math.floor(r() * list.length) % list.length];
    const used = [...new Set([...tpl.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];
    let text = tpl;
    for (const k of used) {
      if (ctx[k] != null) { text = text.replaceAll(`{${k}}`, String(ctx[k])); continue; }
      const pool = slots[k] ?? slots[k === 'a' ? 'task' : k === 'b' ? 'item' : k];
      if (pool?.length) { text = text.replaceAll(`{${k}}`, pool[Math.floor(r() * pool.length) % pool.length]); continue; }
      text = text.replaceAll(`{${k}}`, k);
    }
    text = text.replace(/\s+/g, ' ').trim();
    if (text.length > cap) text = text.slice(0, cap);
    // recent — множество хэшей (secondary.js) ИЛИ сырых строк (тесты, UI): принимаем и то, и другое
    if (recent && (recent.has(text) || recent.has(hash(text)))) continue;
    recent?.add(hash(text));
    return text;
  }
  // всё запрещено — берём строку по ротации, чтобы не повторять последнюю
  const tpl = list[Math.floor(r() * list.length) % list.length];
  return tpl.replace(/\{(\w+)\}/g, (_, k) => ctx[k] ?? slots[k]?.[0] ?? slots[k === 'a' ? 'task' : k === 'b' ? 'item' : k]?.[0] ?? k);
}

/** «думаю вслух» для вторичного интеллекта: мысль + намерение */
export function thought(lang = 'ru', { plan = null, risk = null, task = null, obs = null, recent = null } = {}) {
  const ctx = {
    a: plan?.via ?? task?.kind ?? 'plan',
    b: task?.item ?? 'цель',
    block: obs?.block ?? task?.item ?? null,
    reason: risk?.why ?? null,
    mood: null,
  };
  const head = line(lang, 'think', ctx, { recent });
  return risk && risk.risk > 5 ? `${head} ${line(lang, 'danger', ctx, { recent })}` : head;
}

export const INTENTS = Object.keys(T.ru);
export const CORPUS_LANGS = Object.keys(T);
