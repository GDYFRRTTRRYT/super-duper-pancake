# voices/ — озвучка агента

Здесь живут реплики, которые агент говорит вслух (как `speak_model` в mindcraft, но с
возможностью положить **готовые** записи). Два источника звука, по приоритету:

1. **Записанные клипы** из этого каталога — их может сделать кто угодно (голос актёра,
   другой TTS, твой микрофон). Агент подбирает их по языку → интенту → совпадению слов.
2. **Синтез на лету** — `openai` (`/audio/speech`), `edge-tts`, системный `say`/`espeak-ng`.
   Сynth-файлы кэшируются в `voices/cache/` и пересинтезируются только при новом тексте.

```
voices/
├── README.md          ← этот файл
├── phrases.json       ← канонический набор реплик (ru, en, de, uk, tr)
├── manifest.json      ← индекс: id, lang, file, text, intent, emotion, by, bytes
├── <lang>/<id>.mp3    ← готовые клипы (их создаёт scripts/make-voices.js или ты)
├── inbox/             ← сюда кладут чужие записи для импорта
└── cache/             ← синтезированное на лету (в .gitignore)
```

## Сделать озвучку самому

```bash
npm run voices:make -- --lang ru,en --engine auto     # детектит доступный движок
npm run voices:make -- --engine edge                  # edge-tts (pip install edge-tts)
npm run voices:make -- --engine openai --speak-model openai/gpt-4o-mini-tts/echo --key $OPENAI_API_KEY
npm run voices:make -- --engine dry                   # только план в манифесте, без аудио
npm run voices:list                                   # что есть и чего не хватает
```

Строки с переменными (`{block}`, `{item}`) в манифесте получают `file: null` — их агент
синтезирует на лету, а не берёт из библиотеки. `{name}` подставляется при генерации
(`--name andy`).

## Как отдать свои файлы (другу, актёру, кому угодно)

Схема папки: `voices/inbox/<lang>/<id>.<ext>` + опционально текст рядом — `<id>.txt`.

```bash
# пример: ru-озвучка от актёра
mkdir -p voices/inbox/ru
cp /wherever/diamant.wav  voices/inbox/ru/found.wav
echo 'О! Это {block}. Забираю.' > voices/inbox/ru/found.txt
npm run voices:import          # скопирует в voices/ru/found.wav и допишет в манифест
npm run voices:import -- --move  # то же, но переместит из inbox
```

Можно принять и **чужой манифест** (например сборник из 40 реплик с описанием):

```bash
npm run voices:import -- --from pack.json --json
```

формат `pack.json`:

```json
{ "lines": [
  { "id": "found", "lang": "ru", "file": "audio/found.mp3", "text": "О! Это {block}. Забираю.",
    "intent": ["found", "mining"], "emotion": "joy", "voiceTag": "ru-RU", "by": " voices by @actor" }
] }
```

Повторный импорт ничего не портит: запись с тем же `id`+`lang` пропускается, если не указать
`--force`.

## Подключение в агенте

```js
const stack = createStack({
  bot, world, transport,
  language: 'ru',                       // язык промпта, отказов и озвучки (ru|en|de|uk|tr)
  tts: {
    enabled: true,                      // выключить совсем: { enabled: false }
    engine: 'auto',                     // auto | openai | edge | system | none
    voiceDir: 'voices',
    speakModel: 'openai/gpt-4o-mini-tts/echo',
  },
});
stack.agent.speak('Готово: iron_pickaxe', { intent: 'crafted' });   // клип из библиотеки или синтез
stack.report().voice;  // { language, voiceTag, tts: { engine, library, requested, fromLibrary, synthesized, ... } }
```

CLI: `--language de`, `--tts-engine edge`, `--speak-model openai/tts-1/echo`, `--no-voice`.

Если движок недоступен (нет бинарника, нет ключа), `tts.speak()` возвращает
`{ played: false, via: 'silent' }` и **молчит** — агент не падает и не пишет в чат ошибки
озвучки. Очередь одна, реплики не накладываются, переполнение (8) сбрасывается.
