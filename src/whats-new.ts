/**
 * «What's new» (#37): a notification dot on the Help menu after the app
 * updated (a stored viewed version differing from the running one — a
 * plain inequality, so RC↔stable transitions count too) and a modal with
 * the current release's summary. A fresh install records the version
 * silently, no dot. The dot survives restarts until the modal is viewed.
 *
 * The summary lives here — not in i18n.ts — to keep prose out of the UI
 * string table; it is refreshed every release. The link points to the
 * site's changelog with the `from=prosamd` label (Метрика segments by
 * full URL, no utm machinery needed).
 */
import { storageGet, storageSet } from './storage';
import type { Lang } from './i18n';

const KEY = 'prosa.whats-new';

/**
 * Whether the install predates the whats-new key — captured at module
 * load, BEFORE init() runs initZoom(), which writes prosa.zoom on every
 * boot; reading storage inside checkWhatsNew would then light the dot
 * for fresh installs too (control-round BLOCK). A user updating from
 * ≤ rc.4 carries these keys from previous runs; a brand-new profile has
 * none at import time.
 */
const HAD_PRIOR_STATE =
  storageGet('prosa.lang') !== null ||
  storageGet('prosa.theme') !== null ||
  storageGet('prosa.zoom') !== null ||
  storageGet('prosa.features') !== null;

export const CHANGELOG_URL = 'https://prosamd.ru/changelog.html';

/** User-facing summary of the current release, refreshed per release.
 *
 * STYLE RULES for this list (owner-approved 2026-10-16 — keep them with
 * the code, this window is NOT the GitHub release notes):
 * - one line per item, as short as possible; the verb leads where it
 *   reads naturally («Добавлены…», «Новый…»); trim the wording, never
 *   cut items to make room
 * - user-facing changes only — no technical items, no internals
 * - hotkeys in parentheses, only the essential ones
 * - the details live on the site (prosamd.ru/changelog), not here
 * - «нажатие», not «щелчок»/«клик»; RU and EN stay mirrored
 * - order follows value for the UPGRADING user, not release headlines
 * - reviewed by copywriter + tech writer + product before the owner
 *   signs off; GitHub release notes follow their own rules
 *   (prosa-changelog skill), this window does not replace them. */
const RELEASE_SUMMARY: Record<Lang, string[]> = {
  ru: [
    'Настройки: режим при открытии файла — Просмотр, Визуальный редактор, Код или Сплит; выбор сохраняется между запусками.',
    'Правки на вкладке больше не теряются при сохранении после возврата к ней.',
    'Нетронутый файл после переключения вкладок сохраняется без изменений.',
  ],
  en: [
    'Settings: opening mode — Reading, Visual editor, Code or Split; the choice persists between launches.',
    'Edits on a tab are no longer lost when saving after returning to it.',
    'An untouched file is saved unchanged after switching between tabs.',
  ],
  // #168: a third dictionary joins — every future release adds a zh line
  // alongside RU/EN here.
  zh: [
    '设置：新增“文件打开模式”——阅读、可视化编辑器、代码或分屏，选择在启动之间保留。',
    '返回标签页后保存，编辑内容不再丢失。',
    '在标签页之间切换后，未编辑的文件保存时保持原样。',
  ],
};

export function whatsNewItems(lang: Lang): string[] {
  return RELEASE_SUMMARY[lang];
}

/**
 * Decide whether the «What's new» dot should light up. Returns the
 * verdict through the callback (`pending: true` = updated since the last
 * view). A first run just records the version — with one upgrade carve-out
 * (review M2): a user updating from a build that predated this key (≤ rc.4)
 * has no `prosa.whats-new`, but carries other prosa.* keys from past runs;
 * the debut release must still show them the dot. The snapshot is taken at
 * module load (see HAD_PRIOR_STATE): no keys at import time = a genuinely
 * fresh install.
 */
export function checkWhatsNew(appVersion: string, onPending: (pending: boolean) => void): void {
  if (!appVersion) return;
  const seen = storageGet(KEY);
  if (seen === null) {
    storageSet(KEY, appVersion);
    if (HAD_PRIOR_STATE) onPending(true);
    return;
  }
  onPending(seen !== appVersion);
}

/** The modal was opened — the current version counts as viewed now. */
export function markWhatsNewSeen(appVersion: string): void {
  if (appVersion) storageSet(KEY, appVersion);
}
