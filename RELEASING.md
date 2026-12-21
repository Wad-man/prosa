# Как выпустить релиз

Требуемые секреты репозитория (Settings → Secrets and variables → Actions):

- `TAURI_SIGNING_PRIVATE_KEY` — содержимое `src-tauri/keys/prosa-updater.key`
  (подпись пакетов обновления; **держите бэкап этого ключа** — без него уже
  установленные версии не смогут обновляться).

Релизы публикуются в этом же репозитории (`Wad-man/prosa`) штатным
`GITHUB_TOKEN`; отдельных PAT не нужно.

## Шаги

1. **Полный QA-прогон** (`/prosa-qa`, все агенты) — обязателен и не замещается
   выборочными проверками, живыми dev-проверками или внешними ревью; замена
   возможна только с явным одобрением владельца, зафиксированным в issue.
   Урок P0 rc.7 (2026-10-15): «замещённый» прогон пропустил непарный `/*`,
   сломавший оглавление в опубликованном релизе.
2. Поднять версию в трёх файлах: `package.json`, `src-tauri/tauri.conf.json`,
   `src-tauri/Cargo.toml` (и `src-tauri/Cargo.lock`; коммит «Bump version to X.Y.Z»).
   В том же круге обновить `RELEASE_SUMMARY` в `src/whats-new.ts` — окно
   «Что нового» после обновления (правила текста — в комментарии у константы;
   текст подписывает владелец).
   **Релиз-кандидат** — своя версия `X.Y.Z-rc.N` в тех же файлах и в двух
   строках `package-lock.json` (коммит «Bump version to X.Y.Z-rc.N»): тег должен
   совпадать с ней дословно — `scripts/make-updater-json.mjs` сверяет тег с
   `version` из `tauri.conf.json` и упадёт на «v0.3.5-rc.1» при версии «0.3.5».
   Поэтому версия кандидата поднимается до полного QA-прогона (шаг 1), а не
   после него; перед стабильным тегом — коммит «Bump version to X.Y.Z».
3. Запушить в `main`, затем проставить тег:

   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

4. Workflow [`release.yml`](.github/workflows/release.yml) соберёт подписанные
   пакеты и создаст **черновик** релиза в этом репозитории: установщики NSIS
   + их подписи `.sig` (для NSIS установщик и есть пакет обновления),
   portable exe и `latest.json` (скрипт `scripts/make-updater-json.mjs`
   сверяет тег с версией в конфигах и падает при несовпадении).
5. В черновике заполнить RU/EN заметки и опубликовать (RC — обязательно
   с галкой pre-release). С этого момента приложение видит обновление:
   `releases/latest/download/latest.json`.

   Черновик создаёт `github-actions[bot]`; его автотекст — это
   `.github/release-notes-template.md` (текст прошлого релиза, не заметки
   нового), поэтому заметки заменяются целиком, а конец записанного текста
   сверяется по API (однажды текст обрезался на первом `<sub>`):

   ```bash
   gh release edit vX.Y.Z-rc.N -R Wad-man/prosa --notes-file notes.md
   gh release edit vX.Y.Z-rc.N -R Wad-man/prosa --draft=false --prerelease
   ```

   Публиковать нужно этой же командой gh, а не «голым» PATCH по API
   (`gh api -X PATCH …/releases/<id> -F draft=false`): без явного `tag_name`
   GitHub переименовывает тег черновика бота в служебный `untagged-<hash>` и
   создаёт такой же ref в репозитории (v0.3.5-rc.1, 2026-12-21). Лечение:
   `-f tag_name=vX.Y.Z-rc.N` в том же PATCH и удаление служебного ref.

   Для `.deb` версия кандидата «новее» стабильной (`0.3.5-rc.1` > `0.3.5`
   в dpkg), поэтому переход с кандидата на стабильную — понижение: в заметках
   RC нужна строка вида
   `sudo apt install --allow-downgrades ./ProsaMD_X.Y.Z_amd64.deb`.

   Windows выходит двумя сборками — x64 и ARM64 (#188): в черновике два
   установщика (`*_x64-setup.exe`, `*_arm64-setup.exe`), два portable exe,
   в `latest.json` ключи `windows-x86_64` и `windows-aarch64`. Установленная
   x64-версия обновляется x64-сборкой и не переходит на ARM64 сама — в заметки
   включать строку «для Windows на ARM нужна сборка ARM64». Устройства на ARM
   у команды нет: CI собирает и запускает ARM64-сборку на раннере
   `windows-11-arm` (процесс жив, окно показано, заголовок от фронта, есть
   процесс WebView2); поведение WebView2, перетаскивание и печать проверяет
   ручной чек-лист «Windows ARM64» в `/prosa-qa`, когда появится устройство.

Установленная вручную сборка обновляется при запуске (тихо) или по клику по
версии в статусной строке. У пользователей версии ≤ 0.1.3 автообновления нет —
им нужен ручной переход на 0.1.4+.

## Инциденты: плохой стабильный релиз

Апдейтер раздаёт `releases/latest/download/latest.json` — плохой стабильный
релиз доедет до всех, кто проверяет обновления. У RC такого риска нет:
prerelease не попадает в `releases/latest` и апдейтером не раздаётся.

Порядок действий:

1. **Остановить раздачу** (в течение минут; спасает тех, кто ещё не обновился):

   ```bash
   gh release edit vX.Y.Z -R Wad-man/prosa --draft
   ```

   Релиз уходит из `releases/latest`, клиенты снова видят манифест предыдущего
   стабильного. Важно: **апдейтер не понижает версии** — тех, кто уже успел
   обновиться, лечит только хотфикс.
2. **Хотфикс** — обычные шаги выше, но ускоренно: версия строго выше плохой
   (`X.Y.Z+1`), тег → CI → черновик → короткий QA-прогон (`/prosa-qa`) → publish.
3. **Коммуникации**: ответы на обращения (feedback/issues), при заметном ущербе —
   пост через `/prosa-announce`; в заметках хотфикса — что сломалось и что делать.
4. **Ретро в тот же день**: регрессионная фикстура R-XXX в навыке `prosa-qa`
   (MAINTENANCE.md) с ответом на вопрос «почему QA это не поймал».

Отката не требуется, если: ошибка только в заметках релиза (`gh release edit
vX.Y.Z --notes-file …`) или пострадал RC — закрыть/удалить его черновик и тег,
стабильных пользователей он не касался.

## История: миграция с prosa-releases (v0.1.8)

До v0.1.8 релизы жили в отдельном публичном репозитории
[Wad-man/prosa-releases](https://github.com/Wad-man/prosa-releases) — пока
исходники были приватными, только так обновления были доступны анонимно.
После открытия кода релизы переехали в основной репозиторий.

v0.1.8 — переходный релиз, опубликованный в **обоих** репозиториях: копии
≤ 0.1.7 опрашивают старый endpoint в prosa-releases, получают манифест 0.1.8
и обновляются на версию, которая уже опрашивает основной репозиторий.
Поэтому prosa-releases **заморожен, но не удалён** — старые установщики и
portable-сборки в обращении продолжают его опрашивать.

Одноразовая процедура зеркала (уже выполнена для v0.1.8; приведена для
истории — если бы её пришлось повторять):

```bash
# 1) опубликовать vX.Y.Z в Wad-man/prosa (обычный стабильный релиз);
# 2) скачать его ассеты и переопубликовать в prosa-releases КАК ЕСТЬ:
TMP=$(mktemp -d)
gh release download vX.Y.Z --repo Wad-man/prosa --dir "$TMP"
gh release create vX.Y.Z --repo Wad-man/prosa-releases \
  --title "ProsaMD vX.Y.Z" \
  --notes "Релизы переехали в Wad-man/prosa. Releases moved to the main repo." \
  "$TMP"/*
```

Два критичных условия: `latest.json` берётся из релиза prosa **без пересборки**
(URL пакета внутри указывает на ассет в prosa — именно так старые клиенты
переключаются на новый репозиторий), а релиз-зеркало публикуется стабильным
(не draft и не prerelease) — иначе `releases/latest` его не отдаст и старые
клиенты не увидят апдейт.

Хвост миграции: секрет Actions `RELEASES_REPO_TOKEN` удалён; сам PAT больше
не нужен — отозвать на
[github.com/settings/personal-access-tokens](https://github.com/settings/personal-access-tokens).

## Локальная проверка без публикации

```bash
export PATH="$HOME/.cargo/bin:$PATH"
TAURI_SIGNING_PRIVATE_KEY="$(cat src-tauri/keys/prosa-updater.key)" npx tauri build
node scripts/make-updater-json.mjs vX.Y.Z   # сгенерирует latest.json и распечатает URL
```

Windows ARM64 (нужна цель `rustup target add aarch64-pc-windows-msvc` и
компонент VS «MSVC v143 — C++ ARM64 build tools»):

```bash
TAURI_SIGNING_PRIVATE_KEY="$(cat src-tauri/keys/prosa-updater.key)" \
  npx tauri build --target aarch64-pc-windows-msvc
node scripts/make-updater-json.mjs vX.Y.Z \
  --nsis-arm64 src-tauri/target/aarch64-pc-windows-msvc/release/bundle/nsis
```

Для релиза macOS (репозиторий prosa-mac) скрипт вызывается с тегом вида
`vX.Y.Z-mac.N` и флагами `--repo Wad-man/prosa-mac --no-windows` (описание —
в заголовке скрипта). Релиз этого репозитория эти флаги не использует.
