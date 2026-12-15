# voices/inbox/ — входящие озвучки

Положи сюда свои или чужие записки по схеме `<lang>/<id>.<mp3|wav|ogg|m4a|opus|flac>`
(плюс опционально `<id>.txt` с текстом реплики) и запусти:

```bash
npm run voices:import
```

Файлы отсюда копируются в `voices/<lang>/` и регистрируются в `voices/manifest.json`.
