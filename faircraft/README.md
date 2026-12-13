# faircraft

Один агент для Minecraft Java вместо девяти репозиториев: тело на mineflayer,
многослойный мозг с фолбэком без LLM, и **обязательный гейт честности** между
мозгом и миром. Нейросеть физически не может полететь, пробить блок дальше 4.5
блока, копнуть сквозь стену или сломать камень без приседа под плитой — такие
действия не отправляются на сервер, а возвращаются модели как объяснённый отказ.

```
faircraft/
├── src/
│   ├── fairness/      rules.js  — каноны ванильного выживания (рич, хитбокс, время копки)
│   │                  world.js  — геометрия: AABB, плиты, raycast, bestReach
│   │                  gate.js   — FairPlayGate: единственная дверь к миру
│   │                  perception.js — что агент имеет право знать (без X-ray)
│   │                  physics.js — MotionAuditor: полёт / speedhack / телепорт / no-clip
│   ├── brain/         guard.js  — LogGate: починка «brain disconnected» (дедуп + throttle)
│   │                  client.js — Brain: backoff, circuit breaker, урезание контекста
│   │                  intents.js — детерминированное понимание без LLM
│   │                  memory.js — общая база знаний (навыки/уроки/эпизоды)
│   │                  session.js — сессия, переживающая рестарт
│   │                  transports.js — OpenAI-совместимый /chat/completions (включая Ollama, LM Studio)
│   ├── body/          fake.js   — headless-тело + виртуальные часы (для тестов)
│   │                  mineflayer.js — обёртка живого бота, закрывает чит-пути
│   ├── adapters/mindcraft.js — патч поверх существующего Mindcraft (без переписывания 18 моделей)
│   ├── tools.js       agent.js  index.js  cli.js
├── roles/             andy.json, crew.json (команда из 4 ролей)
└── test/              33 теста, из них 1 live (пропускается без сервера)
```

## Быстрый старт

```sh
cd faircraft
npm test                      # 33 теста, без интернета и без Minecraft
node src/cli.js --demo        # сценарий: агент пытается читить, гейт режет
```

Живой сервер (Minecraft Java ≤ 1.21.x, `online-mode=false`, или лицензия через `--auth microsoft`):

```sh
npm i mineflayer mineflayer-pathfinder      # уже стоит в faircraft/node_modules
node src/cli.js --host 127.0.0.1 --port 55916 --username andy \
  --model gpt-4o-mini --goal "добыть 8 iron_ore"
```

Локальная модель без ключа: `--baseUrl http://localhost:11434/v1 --model qwen2.5:7b` (Ollama)
или `--baseUrl http://localhost:1234/v1` (LM Studio).

Патч уже запущенного Mindcraft — без переписывания его 18 файлов моделей:

```js
// в main.js Mindcraft, сразу после создания агента
import { patchMindcraft } from 'faircraft/src/adapters/mindcraft.js';
const { report } = patchMindcraft({ agent: myAgent });
```

## Что именно блокируется

| Правило | Число | Код отказа | Класс чита |
|---|---|---|---|
| Дистанция глаз → грань блока | **4.5** блока (`player/block_interaction_range`) | `out_of_reach` | reach |
| Дистанция глаз → сущность | **3.0** блока | `out_of_reach` | reach/killaura |
| Нет прямой видимости грани | raycast по AABB, плиты учитываются | `no_line_of_sight` | X-ray |
| У блока нет открытой грани | обложен со всех сторон | `no_exposed_face` | X-ray |
| Голова в блоке, встать нельзя | обязан быть в приседе (глаза 1.27, хитбокс 1.5) | `must_crouch` | physics |
| Тело не помещается даже в приседе | no-clip | `inside_block` | noclip |
| Блок не входил в поле зрения | агент его «не знает» | `unknown_block` | X-ray |
| Копка быстрее половины нормы | `1.5 × hardness / speed` | `instabreak` | instant_break |
| Блок исчез без сеанса копки | подмена пакетов | `no_dig_progress` | packet order |
| Открытый инвентарь/верстак | запрещено с 1.20.5 | `screen_open` | inventory mining |
| `bot.teleport` / `bot.setVelocity` | метод бросает исключение | — | fly/tp |
| `/give`, `/tp`, `/setblock`, `/gamemode` | в чат не уходит | `command` | console |
| Ставить блок в себя | пересечение AABB игрока | `inside_player` | physics |
| bedrock / barrier / command_block | не ломаются в выживании | `unbreakable` | creative_only |

Отказ всегда содержит `fix` («подойти ближе», `bot.crouch() → повторить`), и эта
подсказка попадает в следующий запрос модели — поэтому агент учится делать
легально, а не упирается в стену. Три одинаковых отказа записываются уроком в
общую базу знаний команды.

## Починка «brain disconnected»

**Причина.** В Mindcraft строка-заглушка `'My brain disconnected, try again.'`
зашита в каждый из 18 адаптеров моделей (`src/models/gpt.js:84`, `claude.js:54`,
`ollama.js:43`, `groq.js:67`, `replicate.js:83`, …). Любой сбой API — неверный
ключ, 429, таймаут — превращается в **ответ агента**, и цикл `handleMessage`
(plus self-prompter) печатает её в чат на каждой итерации: без пауз, без
дедупликации, без ограничения частоты. Отсюда «каждую миллисекунду».

**Что сделано.**
- Ошибка больше никогда не становится текстом ответа: `Brain.complete()`
  возвращает `{ ok: false, code: 'breaker_open' | 'offline' }` (`src/brain/client.js`).
- Экспоненциальный backoff (500 мс → ×2 → до 30 с) и circuit breaker: после 3
  подряд ошибок запросы к API не идут вовсе, рубильник открывается на 30 с.
- `LogGate` (`src/brain/guard.js`): одна строка на категорию сбоя в окне, повторы
  считаются и досылаются одной сводкой («ещё N повторов подавлено»); в чат — не летит.
- Пока мозг офлайн, работает детерминированный слой `intents.js` — простые
  команды («копай 4 желез», «иди за мной», «собери 8 дерева») выполняются и без LLM.
- Страховка для чужого кода: `guardChatClient(bot, gate)` перехватывает
  `bot.chat` и вырезает заглушки, если их печатает непереписанный код.

Тесты: `60 падений API подряд → ровно 1 строка в логе и 0 в чате`
(`test/brain.test.js`), `patchMindcraft: 60 заглушек → 0 в мире, 1 в консоли`
(`test/mindcraft-patch.test.js`).

## Что откуда взято

| Механизм | Откуда | Где смотреть в `vendor/` |
|---|---|---|
| `!команды` вместо генерации кода, профили JSON, урезание контекста при «Context length» | mindcraft | `mindcraft/src/agent/commands/`, `mindcraft/src/models/gpt.js` |
| Многослойное понимание (паттерны → overlap → LLM), работа без LLM, приоритеты действий | golemkit | `golemkit/src/brains/intents/brain.ts` |
| Сессия переживает рестарт; refusal slash-команд от агента | minecraft-agent-harness | `minecraft-agent-harness/src/model/session.js`, `src/body/chat-guard.js` |
| Общая база знаний, навык с ником/координатами не получает `validated` | augi-craft | `augi-craft/knowledge/`, `runtime/` |
| Роли и локальные модели (Ollama) для команды агентов | minecraft-agent-swarm | `minecraft-agent-swarm/README.md` |
| Исполнение правил на уровне приложения, а не уговоров модели | mc_aiplayer (server-side Fabric) | `mc_aiplayer/` |
| Процедурная генерация структур файлом вместо «блок за блоком» | BuilderGPT | `BuilderGPT/` (пока не встроено — см. «Чего нет») |

## Чего здесь сознательно нет

- **Это не слияние девяти кодовых баз.** Языки разные (JS, TS, Python, Java),
  архитектуры несовместимы (клиент-бот vs Fabric-мод vs self-play-движок).
  Перенесены механизмы, а не 173 МБ кода. `vendor/` лежит в .gitignore — там
  оригиналы, если нужно что-то дозаимствовать.
- **Нет проверенного живого прогона**: в песочнице нет Minecraft-сервера и выхода
  в интернет. Офлайн-контракт (33 теста) покрыт; для сервера есть `test/live.test.js`
  (запускается при заданном `FAIRCRAFT_MC_HOST`) и `--host` в CLI.
- **NeoForge/модпаки** (golemkit умееет) — не портированы: нужны mod channels.
- **Зрение (скриншоты + vision-модель)** — не портировано; вместо него `Perception`
  даёт модели только видимые блоки.
- **Точное время копки** — нижняя оценка `1.5 × hardness / speed` с запасом
  `latencyTolerance` (по умолчанию 0.5): ловит instabreak в 2×+ ускорения, не
  цепляя легальную копку с пингом. Точную таблицу для своей версии можно взять из
  `minecraft-data` — `digProfile()` принимает `customHardness`.
- **Поведение client-side чита** (Baritone/Alto Clef) не воспроизводится: тот путь —
  мод с привилегированным доступом к миру, а «честный агент» — как раз то, что здесь.
