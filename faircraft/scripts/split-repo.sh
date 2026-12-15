#!/usr/bin/env bash
# Собрать ОТДЕЛЬНЫЙ репозиторий AI_minecraft_integration из подпапки faircraft/.
#
#   bash faircraft/scripts/split-repo.sh                # → ../AI_minecraft_integration
#   DEST=~/code/AI_minecraft_integration bash faircraft/scripts/split-repo.sh
#   TAG=v0.4.0 bash faircraft/scripts/split-repo.sh
#
# После этого публикация одна команда (нужен твой GitHub-токен с правом создавать репо):
#   gh repo create AI_minecraft_integration --public --source ../AI_minecraft_integration --push
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${DEST:-$(dirname "$SRC")/AI_minecraft_integration}"
TAG="${TAG:-v$(node -e "process.stdout.write(require('$SRC/package.json').version)")}"
NAME="${NAME:-AI_minecraft_integration}"

echo "источник: $SRC"
echo "приемник: $DEST (тег $TAG)"

rm -rf "$DEST"
mkdir -p "$DEST"

# что едем в отдельный репозиторий (всё, что нужно пакету; мусор и кэши — нет)
for item in src scripts voices roles test package.json README.md LICENSE; do
  [ -e "$SRC/$item" ] || { echo "  ! нет $item — пропускаю"; continue; }
  cp -R "$SRC/$item" "$DEST/"
done
rm -rf "$DEST/node_modules" "$DEST/.faircraft" "$DEST/voices/cache"

cat > "$DEST/.gitignore" <<'EOF'
node_modules/
.faircraft/
voices/cache/
voices/inbox/*
!voices/inbox/README.md
*.log
.DS_Store
EOF

# README: путь к подпапке больше не нужен, репозиторий и есть пакет
python3 - "$DEST/README.md" "$NAME" <<'PY'
import sys, re
path, name = sys.argv[1], sys.argv[2]
s = open(path, encoding='utf-8').read()
s = s.replace("cd faircraft && npm install", "npm install")
s = s.replace("cd faircraft && npm test", "npm test")
s = s.replace("cd faircraft && npm pack", "npm pack")
s = s.replace("cd faircraft && npm publish", "npm publish")
s = s.replace("cd super-duper-pancake/faircraft && npm install", "npm install")
s = s.replace("cd super-duper-pancake-faircraft-v0.4.0/faircraft && npm install", "npm install")
s = re.sub(r"`faircraft/` (репозитория|в репозитории)[^\n]*", f"корень репозитория `{name}`", s)
s = s.replace("GDYFRRTTRRYT/super-duper-pancake/archive/refs/tags/", f"GDYFRRTTRRYT/{name}/archive/refs/tags/")
s = s.replace("GDYFRRTTRRYT/super-duper-pancake/releases", f"GDYFRRTTRRYT/{name}/releases")
s = s.replace("git clone --depth 1 -b ", "git clone --depth 1 ")
s = s.replace(f"super-duper-pancake.git", f"{name}.git")
s = s.replace("npm install github:<твой-логин>/faircraft", f"npm install github:<твой-логин>/{name.lower()}")
if s.startswith('# '):
    first, _, rest = s.partition('\n')
    s = first.replace('faircraft — ', f'{name} (пакет faircraft) — ', 1) + '\n' + rest
else:
    s = "# " + name + "\n\n" + s
open(path, 'w', encoding='utf-8').write(s)
print("README адаптирован под корневой пакет")
PY

python3 - "$DEST/package.json" "$NAME" <<'PY'
import sys, json
path, name = sys.argv[1], sys.argv[2]
d = json.load(open(path, encoding='utf-8'))
d['name'] = 'ai-minecraft-integration'
d['repository'] = {'type': 'git', 'url': f'https://github.com/GDYFRRTTRRYT/{name}.git'}
d['homepage'] = f'https://github.com/GDYFRRTTRRYT/{name}'
d['bugs'] = {'url': f'https://github.com/GDYFRRTTRRYT/{name}/issues'}
json.dump(d, open(path, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
open(path, 'a', encoding='utf-8').write('\n')
print('package.json →', d['name'], d['version'])
PY

cd "$DEST"
git init -q -b main
GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-faircraft}" GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-faircraft}" \
GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-faircraft@users.noreply.github.com}" GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-faircraft@users.noreply.github.com}" \
  git config --get user.name >/dev/null 2>&1 || true
git config user.name "${GIT_AUTHOR_NAME:-faircraft}"
git config user.email "${GIT_AUTHOR_EMAIL:-faircraft@users.noreply.github.com}"
git add -A
git commit -q -m "$NAME $TAG — честный LLM-агент Minecraft: любая версия, все рецепты и туториалы, второй ИИ, 5 языков, озвучка"
git tag -a "$TAG" -m "$NAME $TAG"
echo
echo "готово: $DEST ($(git rev-list --count HEAD) коммит, $(find . -path ./.git -prune -o -type f -print | wc -l) файлов)"
echo "публикация:"
echo "  gh repo create $NAME --public --source $DEST --push"
echo "  cd $DEST && gh release create $TAG --generate-notes"
echo "проверка локально:"
echo "  cd $DEST && npm install && npm test"
