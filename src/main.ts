import {
  ask,
  message,
  open as openFileDialog,
  save as saveFileDialog,
} from '@tauri-apps/plugin-dialog';
import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs';
import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  readText as readClipboardText,
  writeText as writeClipboardText,
  writeHtml as writeClipboardHtml,
} from '@tauri-apps/plugin-clipboard-manager';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getVersion } from '@tauri-apps/api/app';
import { VisualEditor } from './editor/visual';
import { SourceEditor } from './editor/source';
import { setImageContext } from './editor/image-assets';
import { editorStrings } from './editor/crepe-locale';
import {
  sourceSetBlock,
  sourceToggleMark,
  sourceUndoRedo,
  sourceSelectAll,
  sourceSelectionText,
  sourceDeleteSelection,
  sourceInsertText,
  sourceCurrentBlock,
  sourceDeleteLines,
  sourceToggleTask,
  sourceClearFormatting,
  sourceHeadings,
} from './editor/md-source';
import type { BlockId, MarkId } from './editor/actions';
import { splitFrontMatter } from './frontmatter';
import { markdownToHtml } from './markdown-html';
import {
  printErrorLabel,
  printIsWindowsPipeline,
  printSheetDocument,
  savePdfDocument,
  savePdfErrorLabel,
} from './print';
import { CHANGELOG_URL, checkWhatsNew, markWhatsNewSeen, whatsNewItems } from './whats-new';
import { MenuBar, type MenuSection } from './menu';
import { TocPanel } from './toc';
import { OpenFilesPanel } from './open-files';
import { TabStrip } from './tabs';
import { StartScreen } from './start-screen';
import { addRecent, listRecent, removeRecent } from './recent';
import { isFeatureEnabled, setFeatureEnabled, onFeaturesChanged } from './features';
import { applyWebView2DragFix } from './platform/webview2-dnd';
import { getLang, t } from './i18n';
import { autoUpdateEnabled, onLangChanged, setAutoUpdateEnabled, setLanguage, setOpeningMode, setThemeMode, themeMode, openingMode, type ThemeOrigin } from './settings';
import { FindReplaceBar } from './search';
import { initZoom, zoomIn, zoomOut, zoomReset } from './zoom';
import './styles.css';

// Must run before the editors mount: it re-routes DataTransfer writes so
// HTML5 drag-and-drop survives inside the WebView2 shell (see module comment).
applyWebView2DragFix();

// #66/#110: two-level mode model — Просмотр ↔ Редактирование on top, the
// editing submodes below: visual, source and split (#62 MVP: editable code
// + a live preview that follows it). Reading and the visual editor share
// one VisualEditor instance — switching between them only flips
// `editable`, the document is never re-parsed. Split keeps both panes
// alive: the source editor owns the content, the visual pane mirrors it
// read-only (one-way sync, #62 stage 1).
type Mode = 'reading' | 'visual' | 'source' | 'split';
type EditMode = Exclude<Mode, 'reading'>;

/** The pane a mode renders in — reading and the split preview live in the
 * visual pane; heading sources and the empty hint key off this. */
const paneOf = (m: Mode): 'visual' | 'source' => (m === 'source' ? 'source' : 'visual');

/** Who owns the document text: the source editor in source/split (the
 * split preview only mirrors it), the visual editor in reading/visual.
 * Content hand-overs and command dispatch follow this, not paneOf. */
const contentOf = (m: Mode): 'visual' | 'source' =>
  m === 'source' || m === 'split' ? 'source' : 'visual';

/** The editing submode the Просмотр ↔ Редактирование switch returns to. */
let lastEditMode: EditMode = 'visual';

const MD_FILTER = [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd', 'txt'] }];
const MD_PATH_RE = /\.(md|markdown|mdown|mkd|txt)$/i;

// Online help destination of the Help (F1) window (#107): the site's
// Markdown docs hub; to be re-pointed at the full manual once site#4 lands
const HELP_URL = 'https://prosamd.ru/markdown/';

// In a plain browser (no Tauri shell) native APIs are unavailable;
// the editor core still works — only window/file integration is skipped.
const inTauri = '__TAURI_INTERNALS__' in window;
const nativeWindow = (): ReturnType<typeof getCurrentWindow> | null =>
  inTauri ? getCurrentWindow() : null;
const currentWindow = nativeWindow();

// #114: the Rust-side channel watchdog runs only in the prosa-mac fork — other
// platforms never ping and never get their webviews recreated
const isMac = /Mac/i.test(navigator.userAgent);

const $ = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} not found`);
  return el;
};

const els = {
  app: $('app'),
  menubar: $('menubar'),
  btnOpenFiles: $('btn-open-files') as HTMLButtonElement,
  tabStrip: $('tabstrip'),
  workspace: $('workspace'),
  themeSwitch: $('theme-switch'),
  btnThemeLight: $('btn-theme-light') as HTMLButtonElement,
  btnThemeDark: $('btn-theme-dark') as HTMLButtonElement,
  btnThemeSystem: $('btn-theme-system') as HTMLButtonElement,
  btnReading: $('btn-mode-reading') as HTMLButtonElement,
  btnVisual: $('btn-mode-visual') as HTMLButtonElement,
  btnSource: $('btn-mode-source') as HTMLButtonElement,
  btnSplit: $('btn-mode-split') as HTMLButtonElement,
  modeSwitch: $('mode-switch'),
  editorHost: $('editor-host'),
  editorPanes: $('editor-panes'),
  btnToc: $('btn-toc') as HTMLButtonElement,
  visualPane: $('visual-editor'),
  sourcePane: $('source-editor'),
  ehLine: $('eh-line'),
  ehPaste: $('eh-paste'),
  ehMode: $('eh-mode'),
  ehSettings: $('eh-settings'),
  ehAllKeys: $('eh-allkeys'),
  ehFormatKbd: $('eh-format-kbd'),
  ehFormat: $('eh-format'),
  emptyHint: $('empty-hint'),
  stPath: $('st-path'),
  stModified: $('st-modified'),
  stCount: $('st-count'),
  stVersion: $('st-version') as HTMLButtonElement,
  stHotkeys: $('st-hotkeys') as HTMLButtonElement,
  aboutOverlay: $('about-overlay'),
  aboutModal: document.querySelector('#about-overlay .modal') as HTMLElement,
  aboutClose: $('about-close') as HTMLButtonElement,
  aboutVersion: $('about-version'),
  aboutDesc: $('about-desc'),
  aboutLicense: $('about-license') as HTMLAnchorElement,
  aboutCheck: $('about-check') as HTMLButtonElement,
  aboutLinks: Array.from(document.querySelectorAll<HTMLAnchorElement>('#about-overlay a')),
  closeOverlay: $('close-overlay'),
  ccText: $('cc-text'),
  ccDontSave: $('cc-dont-save') as HTMLButtonElement,
  ccCancel: $('cc-cancel') as HTMLButtonElement,
  ccSave: $('cc-save') as HTMLButtonElement,
  hotkeysOverlay: $('hotkeys-overlay'),
  hotkeysModal: document.querySelector('#hotkeys-overlay .modal') as HTMLElement,
  hotkeysClose: $('hotkeys-close') as HTMLButtonElement,
  hotkeysTitle: $('hotkeys-title'),
  hotkeysBody: $('hotkeys-body'),
  settingsOverlay: $('settings-overlay'),
  settingsModal: document.querySelector('#settings-overlay .modal') as HTMLElement,
  settingsClose: $('settings-close') as HTMLButtonElement,
  settingsTitle: $('settings-title'),
  settingsLangLabel: $('settings-lang-label'),
  settingsLangRu: $('settings-lang-ru') as HTMLButtonElement,
  settingsLangEn: $('settings-lang-en') as HTMLButtonElement,
  settingsLangZh: $('settings-lang-zh') as HTMLButtonElement,
  settingsThemeLabel: $('settings-theme-label'),
  settingsThemeLight: $('settings-theme-light') as HTMLButtonElement,
  settingsThemeDark: $('settings-theme-dark') as HTMLButtonElement,
  settingsThemeSystem: $('settings-theme-system') as HTMLButtonElement,
  settingsModeLabel: $('settings-mode-label'),
  settingsModeReading: $('settings-mode-reading') as HTMLButtonElement,
  settingsModeVisual: $('settings-mode-visual') as HTMLButtonElement,
  settingsModeSource: $('settings-mode-source') as HTMLButtonElement,
  settingsModeSplit: $('settings-mode-split') as HTMLButtonElement,
  settingsUpdatesLabel: $('settings-updates-label'),
  settingsUpdatesAuto: $('settings-updates-auto') as HTMLInputElement,
  settingsUpdatesAutoLabel: $('settings-updates-auto-label'),
  whatsnewOverlay: $('whatsnew-overlay'),
  whatsnewModal: document.querySelector('#whatsnew-overlay .modal') as HTMLElement,
  whatsnewClose: $('whatsnew-close') as HTMLButtonElement,
  whatsnewTitle: $('whatsnew-title'),
  whatsnewVersion: $('whatsnew-version'),
  whatsnewList: $('whatsnew-list'),
  whatsnewLink: $('whatsnew-link') as HTMLAnchorElement,
};

const visual = new VisualEditor();
let source: SourceEditor | null = null; // lazily created on first switch
const menuBar = new MenuBar();
const toc = new TocPanel();
// #96: the start screen lives inside the empty-state hint
const startScreen = new StartScreen();
// #32: constructed early (installs the window-capture keydown), built
// lazily on the first open; the closures read the live mode/editor state
const findBar = new FindReplaceBar({
  visual,
  getSource: () => source,
  getMode: () => mode,
  isOverlayOpen: () => activeModalOverlay() !== null,
  onEdited: () => markDirty(),
  selectionText,
  focusEditor: focusActiveEditor,
});

let mode: Mode = 'visual';
// #154: the body the VISUAL editor currently holds (null = unknown — a
// load/rebuild ran while it was hidden). Mode switches re-feed setMarkdown
// unconditionally, and a redundant whole-doc replace re-mounts Crepe's UI
// (listener leak, K6) and re-parses the document (a ~1 s stall on 300KB,
// P4); VisualEditor's own lastMd memo is not enough here — it resets on
// milkdown's async update notifications, so this string-level memo at the
// switch sites is the one that decides whether a replace is needed at all
let visualBodySynced: string | null = null;
let filePath: string | null = null;
// name of a file whose contents were loaded without a path (OS drag-drop
// without a usable file URL) — used for the title and the Save As default
let fileSuggestion: string | null = null;
let dirty = false;
let suppressChange = false;
let statsTimer: number | undefined;

// ---------- lossless round-trip bookkeeping (#33, #29) ----------
// The visual mode reserializes markdown (table padding etc.), so byte
// fidelity needs more than getMarkdown():
// - frontMatter: the raw YAML block carved out of the visual editor's body
//   (which would otherwise chew it into hr + headings);
// - savedRaw: the exact bytes of the last load/save — an unedited document
//   writes them back verbatim instead of a reserialization;
// - baseline: the editors' current serialized form right after load/save;
//   content returning to it means "not dirty" (a full Ctrl+Z undoes the
//   dirty flag too) and restores the raw-bytes passthrough on save;
// - editedSinceSave: any real user edit since load/save — keeps the
//   passthrough honest across mode switches (a switched-but-unedited doc
//   still saves its original bytes).
let frontMatter: string | null = null;
// #83(а): a closed `---` block at byte 0 with blank lines inside — held
// byte-for-byte and re-attached on save, but never shown to the editors
// (not even the #fm-view record): remark would rewrite its YAML fields
// into headings, silently corrupting Jekyll/Hugo files on save
let unparsedPrefix: string | null = null;
let savedRaw = '';
let baseline = '';
let editedSinceSave = false;
// #180: the line ending of the file on disk. The editors work in LF only
// (CodeMirror normalizes on load, the visual serialization writes \n), so
// nothing below ever sees the file's own bytes except savedRaw — this flag
// is the memory that lets an edited save put the file's CRLFs back instead
// of rewriting every line ending. Files without a CRLF keep writing LF.
let fileEol: 'lf' | 'crlf' = 'lf';
let dirtyCheckTimer: number | undefined;
// the pending applyLoaded anchor — a recovery landing on top of a fresh
// load must cancel it, or it would anchor the clean state to the draft
let loadAnchorTimer: number | undefined;

// ---------- open files (#11: колонка этапа 1 + полоса табов, 2026-10-30) ----------
// A window holds a SET of documents shown by TWO surfaces (владелец
// 2026-10-30: сайдбар «Открытые» остаётся как был, табы добавляются —
// модель Sublime из заявки #11): the vertical column (#109, этап 1)
// and the horizontal tab strip under the toolbar. Both are pure UI over
// this one state. The active document keeps living in the
// single-document slot above (mode/filePath/dirty/savedRaw/…); leaving a
// tab serializes the slot into DocTab and coming back restores it —
// applyLoaded/applyRecovered already own the editor plumbing, restoring
// only has to reuse their shape.
interface DocTab {
  id: number;
  text: string; // serialized content at the moment of leaving
  path: string | null;
  suggestion: string | null;
  mode: Mode;
  frontMatter: string | null;
  unparsedPrefix: string | null;
  savedRaw: string;
  baseline: string;
  editedSinceSave: boolean;
  fileEol: 'lf' | 'crlf'; // #180: the file's own line endings travel with the tab
  // #182: two different things the old single flag conflated. `dirty` is
  // the unsaved-dot state the tab returns with (restoreTab re-arms it);
  // `unsaved` is «unsaved work exists» — window guards (close/update),
  // list visibility (#157) and the ask-modals all read it, and for an
  // untitled document holding anchored content it is true while the dot
  // is legitimately off (#86 paste anchor).
  dirty: boolean;
  unsaved: boolean;
  // #157: born from an explicit «Новый документ» — an auto placeholder
  // (boot, last-tab close) stays out of the open-files list while empty
  explicit: boolean;
}
let docTabs: DocTab[] = [];
let activeTabId = 0;
let nextTabId = 1;
// #157: the active slot was claimed by an explicit «Новый документ» — an
// empty auto placeholder (boot, last-tab close) stays out of the
// open-files list until it holds content
let activeExplicit = false;
const openFiles = new OpenFilesPanel();
const tabStrip = new TabStrip();
// Ctrl+Tab MRU: most recently used tab ids first; the active tab rides on top
let tabMru: number[] = [];

/**
 * #83 review: a prefix/front-matter block that ended at EOF carries no
 * trailing newline — when the user later adds body text, the join must not
 * glue it onto the closing fence. One separator byte, inserted only when
 * both sides are non-empty (an untouched document keeps its savedRaw
 * passthrough and never passes through here on save).
 */
function withSeparator(block: string, body: string): string {
  if (block === '' || body === '') return block + body;
  return block.endsWith('\n') ? block + body : block + '\n' + body;
}

/** The document as a file: the unparsed prefix (if any) + front-matter +
 * the active editor's content. In the source mode the editor part is the
 * raw body text itself; in the visual mode it is Crepe's serialization of
 * the body with the front-matter block re-attached. */
function currentFullText(): string {
  if (contentOf(mode) === 'source')
    return withSeparator(unparsedPrefix ?? '', source?.getContent() ?? '');
  return withSeparator(unparsedPrefix ?? '', withSeparator(frontMatter ?? '', visual.getMarkdown()));
}

/**
 * #86 review: the paste anchor legitimately clears `dirty`, but an
 * untitled window with content on screen holds text that exists nowhere
 * on disk — the close/new/update guards must still treat it as unsaved.
 */
// The active document's own unsaved state — the tab dot and the tab's
// snapshot flag. NOT the window guard: background tabs do not put a dot
// on the active row.
function activeUnsaved(): boolean {
  return dirty || (filePath === null && currentFullText().trim() !== '');
}

function unsavedContent(): boolean {
  // #11: a background tab's unsaved work must guard the window too —
  // closing the window or installing an update over dirty tabs would
  // silently lose them
  return activeUnsaved() || docTabs.some((tb) => tb.id !== activeTabId && tb.unsaved);
}

/**
 * #71: put the caret into the editor of the current mode — "opened the
 * app, start typing", Notepad/Typora style. DOM focus set while the window
 * was still hidden (setMode during init) does not reliably survive the
 * WebView2 becoming visible, so this re-runs after show() and after a file
 * lands in this window. Reading keeps its no-caret rule (setMode's blur).
 */
function focusActiveEditor(): void {
  if (mode === 'visual') visual.focus();
  else if (contentOf(mode) === 'source') source?.focus();
}

/**
 * The carved-out front-matter block rendered above the document in the
 * visual pane (visible in both the visual editor and reading, #49/#66): a
 * quiet service record showing the block's raw bytes. It deliberately lives
 * OUTSIDE ProseMirror — the model must never round-trip the block (#33) —
 * so it is a plain DOM element the pane owns; editing stays in the source
 * mode, where the block is part of the raw text.
 */
function refreshFrontMatterView(): void {
  const existing = document.getElementById('fm-view');
  if (frontMatter === null) {
    existing?.remove();
    return;
  }
  const view = existing ?? document.createElement('div');
  if (!existing) {
    view.id = 'fm-view';
    els.visualPane.insertBefore(view, els.visualPane.firstChild);
  }
  // the raw block, fences included; the box adds its own bottom spacing, so
  // the display drops the block's final newline AND the blank gap lines the
  // carve absorbed after the closing fence (display-only — saving keeps
  // every byte)
  view.textContent = frontMatter.replace(/(?:[ \t]*\r?\n)+$/, '');
}

function fileName(): string {
  if (filePath !== null) return filePath.split(/[\\/]/).pop() ?? t('untitled');
  return fileSuggestion ?? t('untitled');
}

/** Directory part of a filesystem path; null when there is no separator. */
function dirOf(p: string): string | null {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return i > 0 ? p.slice(0, i) : null;
}

function pluralRu(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function statsText(words: number, chars: number): string {
  const ru = getLang() === 'ru';
  const fmt = (n: number): string => n.toLocaleString(ru ? 'ru-RU' : 'en-US');
  const wordsLabel = ru ? pluralRu(words, 'слово', 'слова', 'слов') : words === 1 ? t('word') : t('words');
  const parts = [`${fmt(words)} ${wordsLabel}`, `${fmt(chars)} ${t('chars')}`];
  if (words > 0) parts.push(`${Math.ceil(words / 200)} ${t('minShort')}`);
  return parts.join(' · ');
}

function refreshEmptyState(): void {
  const empty = currentFullText().trim() === '';
  els.app.classList.toggle('empty', empty);
  // leaving emptiness also leaves the «started writing» state — deleting
  // everything back later honestly returns the start screen (#96)
  if (!empty) els.app.classList.remove('writing');
}

function refreshChrome(): void {
  const prefix = dirty ? '• ' : '';
  const title = `${prefix}${fileName()} — ProsaMD`;
  document.title = title;
  const nw = nativeWindow();
  // #43: a rejected setTitle (missing capability) must surface in dev tools,
  // not vanish — that silence hid the missing permission for releases
  if (nw) void nw.setTitle(title).catch((err) => console.warn('setTitle failed:', err));
  els.stPath.textContent = filePath ?? fileSuggestion ?? t('untitled');
  els.stPath.title = filePath ?? '';
  // #125: only a saved file's path is copyable — the click affordance
  // (and the button semantics) follow the file
  if (filePath !== null) {
    els.stPath.classList.add('copyable');
    els.stPath.setAttribute('role', 'button');
    els.stPath.tabIndex = 0;
  } else {
    els.stPath.classList.remove('copyable');
    els.stPath.removeAttribute('role');
    els.stPath.removeAttribute('tabindex');
  }
  els.stModified.hidden = !dirty;
  updateStats();
  refreshEmptyState();
}

let statsPending = '';
function scheduleStats(): void {
  statsPending = currentFullText();
  window.clearTimeout(statsTimer);
  statsTimer = window.setTimeout(() => {
    const md = statsPending.trim();
    // #131-2: «0 слов · 0 симв.» is noise — an empty document shows no
    // counter at all (the min-read is already gated on words > 0)
    if (md === '') els.stCount.textContent = '';
    else {
      const words = md.split(/\s+/).length;
      els.stCount.textContent = statsText(words, statsPending.length);
    }
    refreshEmptyState();
  }, 250);
}

function updateStats(): void {
  window.clearTimeout(statsTimer);
  statsTimer = window.setTimeout(() => scheduleStats(), 0);
}

function markDirty(): void {
  if (suppressChange) return;
  editedSinceSave = true;
  if (!dirty) {
    dirty = true;
    refreshChrome();
    refreshOpenFiles();
    reportDocState();
  } else {
    scheduleStats();
  }
  scheduleDirtyCheck();
}

// #29: a full undo back to the last saved state is not a change — once
// edits settle, content equal to the baseline clears the dirty flag (and
// the title dot) and re-arms the raw-bytes passthrough for the next save.
function scheduleDirtyCheck(): void {
  window.clearTimeout(dirtyCheckTimer);
  dirtyCheckTimer = window.setTimeout(() => {
    if (!dirty || suppressChange) return;
    if (currentFullText() === baseline) {
      dirty = false;
      editedSinceSave = false;
      refreshChrome();
      refreshOpenFiles();
      reportDocState();
    } else if (filePath === null && baseline !== '' && currentFullText().trim() === '') {
      // #86: an untitled document emptied again is pristine — void the
      // paste anchor so a save writes an empty file, not the stale
      // pasted bytes (the passthrough would have used savedRaw)
      savedRaw = '';
      baseline = '';
      dirty = false;
      editedSinceSave = false;
      refreshChrome();
      refreshOpenFiles();
      reportDocState();
    }
  }, 350);
}

// #86: a paste into a pristine untitled document is new content, not an
// edit of emptiness — once it settles it becomes the clean state, so an
// undo back to the pasted text clears the unsaved dot exactly like a full
// undo after loading a file. The clean state is SNAPSHOT right after the
// paste lands (task 0 — the paste is processed synchronously); if the user
// typed anything before the 350 ms check, the content no longer matches
// and the anchor never fires. Only the FIRST content ever pasted into the
// empty document anchors (baseline === '' gate); typing never passes here.
let pasteAnchorTimer: number | undefined;
function schedulePasteAnchor(): void {
  let snapshot = '';
  window.setTimeout(() => {
    snapshot = currentFullText();
  }, 0);
  window.clearTimeout(pasteAnchorTimer);
  pasteAnchorTimer = window.setTimeout(() => {
    if (filePath !== null || suppressChange || baseline !== '') return;
    const current = currentFullText();
    if (current.trim() === '' || current !== snapshot) return;
    savedRaw = current;
    baseline = current;
    editedSinceSave = false;
    if (dirty) {
      dirty = false;
      refreshChrome();
      reportDocState();
    }
  }, 350);
}

// Keep the Rust side in sync with this window's document state — it routes
// newly opened files (focus / reuse / new window) and warns before an update
// force-closes other windows.
function reportDocState(): void {
  if (!inTauri) return;
  // #11: the Rust side routes an OS-opened file by every path this window
  // holds — dedup must see background tabs too, not just the active doc
  const paths = [
    ...(filePath !== null ? [filePath] : []),
    ...docTabs.filter((tb) => tb.path !== null && tb.id !== activeTabId).map((tb) => tb.path!),
  ];
  void invoke('report_doc_state', {
    path: filePath,
    // unsavedContent (#86 review): an anchored paste clears `dirty`, but
    // the Rust side routes files and warns before update force-closes —
    // untitled on-screen content must count
    dirty: unsavedContent(),
    paths,
  }).catch(() => {});
}

// An untouched untitled document — a newly opened file can take its place
// instead of spawning a window.
function pristine(): boolean {
  return filePath === null && !dirty && currentFullText().trim() === '';
}

// ---------- open files: tab bookkeeping (#11 этап 1) ----------

// The single-document slot is the active tab; docTabs holds snapshots of
// the others (the active one joins them lazily on sync — the boot tab is
// born from the ?file= load and never needs a snapshot until it is left).
function captureActive(): DocTab {
  return {
    id: activeTabId,
    text: currentFullText(),
    path: filePath,
    suggestion: fileSuggestion,
    mode,
    frontMatter,
    unparsedPrefix,
    savedRaw,
    baseline,
    editedSinceSave,
    fileEol,
    dirty,
    unsaved: activeUnsaved(),
    explicit: activeExplicit,
  };
}

function syncActiveIntoTabs(): void {
  const i = docTabs.findIndex((tb) => tb.id === activeTabId);
  const snap = captureActive();
  if (i === -1) docTabs.push(snap);
  else docTabs[i] = snap;
}

// Coming back to a tab rides applyLoaded's plumbing (editors, anchors,
// TOC, chrome) and then re-arms the tab's own bookkeeping: a dirty tab
// keeps its unsaved dot, and its anchors return to the values the document
// left with.
function restoreTab(tab: DocTab): void {
  activeTabId = tab.id;
  applyLoaded(tab.text, tab.path, tab.suggestion ?? undefined, {
    recent: false,
    // #178: the tab's text lands straight in the tab's own mode — no hand-over
    // through the other editor, so a document last seen in «Код» keeps its bytes
    mode: tab.mode,
    // #179: the tab's anchors travel INSIDE the load. A plain assignment after
    // it was overwritten for `baseline`: applyLoaded's anchor timer runs a
    // tick later and re-anchored to the tab's own unsaved text
    anchors: tab.dirty
      ? { savedRaw: tab.savedRaw, baseline: tab.baseline, fileEol: tab.fileEol }
      : { savedRaw: tab.savedRaw, fileEol: tab.fileEol },
  });
  editedSinceSave = tab.editedSinceSave;
  activeExplicit = tab.explicit;
  if (tab.dirty) dirty = true;
  refreshChrome();
}

function tabName(tb: DocTab): string {
  if (tb.path !== null) return tb.path.split(/[\\/]/).pop() ?? t('untitled');
  return tb.suggestion ?? t('untitled');
}

/** #109 §6: имя таба — базовое без расширения md-семейства (полное имя
 * остаётся в подсказке таба); .txt не трогаем — это честный различитель. */
function stripMdExtension(name: string): string {
  return name.replace(/\.(md|markdown|mdown|mkd)$/i, '');
}

/** #157 (схема владельца): список «Открытые» держит настоящие документы —
 * пустой безымянный черновик, поднятый приложением самому (стартовое окно,
 * новорождённая вкладка после закрытия последней), в списке нет, пока в нём
 * не появится символ. Явно созданный «Новый документ» виден сразу; снимок
 * хранит activeUnsaved(), так что dirty покрывает и контент безымянного. */
function tabListed(tb: DocTab): boolean {
  return tb.path !== null || tb.explicit || tb.unsaved;
}

function refreshOpenFiles(): void {
  // keep the invariant: docTabs mirrors the whole window, the active tab
  // included (openAsTab/newFile switch ids before the first load settles)
  if (!docTabs.some((tb) => tb.id === activeTabId)) docTabs.push(captureActive());
  // #157: both surfaces hold real documents only — an empty auto draft is
  // invisible until it gains content; the active tab rides live state
  // (its docTabs snapshot may be stale, same as name/dirty in the map)
  const listed = docTabs.filter((tb) =>
    tb.id === activeTabId ? filePath !== null || activeExplicit || activeUnsaved() : tabListed(tb),
  );
  // колонка этапа 1 — как была: имя с расширением, своя механика видимости
  openFiles.setTabs(
    listed.map((tb) => ({
      id: tb.id,
      name: tb.id === activeTabId ? fileName() : tabName(tb),
      dirty: tb.id === activeTabId ? activeUnsaved() : tb.unsaved,
      active: tb.id === activeTabId,
      hasPath: tb.path !== null,
    })),
  );
  // #109: one document in the window — no column, the chrome is exactly
  // the pre-#11 single-file app; #144: the user's explicit toggle wins
  openFiles.applyVisibility(listed.length > 1);
  els.btnOpenFiles.setAttribute('aria-pressed', String(openFiles.isShown()));
  // полоса табов (2026-10-30): имя — базовое без расширения, полный путь —
  // в подсказке; одноимённые различаются суффиксом родительской папки
  // («README · prosa»)
  const rows = listed.map((tb) => {
    const path = tb.id === activeTabId ? filePath : tb.path;
    return { tb, path, base: stripMdExtension(tb.id === activeTabId ? fileName() : tabName(tb)) };
  });
  const dupCounts = new Map<string, number>();
  for (const { base } of rows) {
    const key = base.toLowerCase();
    dupCounts.set(key, (dupCounts.get(key) ?? 0) + 1);
  }
  tabStrip.setTabs(
    rows.map(({ tb, path, base }) => {
      let name = base;
      if (path !== null && (dupCounts.get(base.toLowerCase()) ?? 0) > 1) {
        const dir = dirOf(path)?.split(/[\\/]/).pop();
        if (dir) name = `${base} · ${dir}`;
      }
      return {
        id: tb.id,
        name,
        title: path ?? '',
        dirty: tb.id === activeTabId ? activeUnsaved() : tb.unsaved,
        active: tb.id === activeTabId,
        hasPath: path !== null,
      };
    }),
  );
}

function touchMru(id: number): void {
  tabMru = [id, ...tabMru.filter((x) => x !== id)];
}

function findTabByPath(path: string): number | null {
  const norm = normalizeTabPath(path);
  if (filePath !== null && normalizeTabPath(filePath) === norm) return activeTabId;
  const tab = docTabs.find((tb) => tb.path !== null && normalizeTabPath(tb.path) === norm);
  return tab ? tab.id : null;
}

async function openAsTab(path: string): Promise<void> {
  // dedup first (Sublime/Notepad canon): an already-open file activates
  // its tab, in this window or another one of this window's tabs
  const existing = findTabByPath(path);
  if (existing !== null) {
    activateTab(existing);
    return;
  }
  // a pristine untitled document takes the file's place — no tab noise
  // for the first file of a window
  if (pristine()) {
    if (await loadPath(path, { opening: true })) refreshOpenFiles();
    return;
  }
  syncActiveIntoTabs();
  const prevId = activeTabId;
  activeTabId = nextTabId++;
  if (!(await loadPath(path, { opening: true }))) {
    // the file never loaded — the slot still holds the previous document
    activeTabId = prevId;
    return;
  }
  touchMru(activeTabId);
  refreshOpenFiles();
}

function activateTab(id: number): void {
  if (id === activeTabId) return;
  const target = docTabs.find((tb) => tb.id === id);
  if (!target) return;
  syncActiveIntoTabs();
  restoreTab(target);
  touchMru(id);
  refreshOpenFiles();
}

async function closeTab(id: number): Promise<boolean> {
  if (id === activeTabId) syncActiveIntoTabs();
  const i = docTabs.findIndex((tb) => tb.id === id);
  if (i === -1) return false;
  const tab = docTabs[i];
  if (tab.unsaved) {
    // #143: the dirty tab asks with the window-close wording — its own
    // document modal, not the open-another-file ask() it used to show; a
    // background tab comes to the front first: the dialog, the save and
    // any «Сохранить как» are document-centric
    if (id !== activeTabId) activateTab(id);
    return await askUnsaved({ kind: 'tab', id }, fileName());
  }
  closeTabNow(id);
  return true;
}

/** The unconditional half of the close — runs after the ask (if any) said
 * yes; also the direct path for clean tabs. */
function closeTabNow(id: number): void {
  if (id === activeTabId) syncActiveIntoTabs();
  const i = docTabs.findIndex((tb) => tb.id === id);
  if (i === -1) return;
  docTabs.splice(i, 1);
  tabMru = tabMru.filter((x) => x !== id);
  if (docTabs.length === 0) {
    // the last tab closed — the window honestly returns to a fresh
    // untitled document (start screen); #157: it is an auto placeholder,
    // out of the open-files list until it gains content or a Ctrl+N
    activeTabId = nextTabId++;
    applyLoaded('', null);
    tabMru = [activeTabId];
  } else if (id === activeTabId) {
    // the closed tab was active: MRU pick, falling back to the neighbour
    const nextId =
      tabMru.find((x) => docTabs.some((tb) => tb.id === x)) ??
      docTabs[Math.min(i, docTabs.length - 1)].id;
    restoreTab(docTabs.find((tb) => tb.id === nextId)!);
    touchMru(nextId);
  }
  refreshOpenFiles();
}

/** #145 «Сохранить»: вкладка выходит на передний план (диалоги и запись
 * документоцентричны) и сохраняется как обычно. */
async function saveTabById(id: number): Promise<void> {
  if (id !== activeTabId) activateTab(id);
  await saveFile(filePath === null);
}

/** #145 «Обновить»: перечитать файл вкладки с диска; несохранённые
 * изменения спрашивают тем же модалом (#143), чистая вкладка — сразу. */
async function reloadTab(id: number): Promise<void> {
  syncActiveIntoTabs();
  const tab = docTabs.find((tb) => tb.id === id);
  if (!tab || tab.path === null) return;
  if (id !== activeTabId) activateTab(id);
  if (tab.unsaved) {
    // ответ «Сохранить»/«Не сохранять» сам перечитает файл (answerCloseAsk)
    await askUnsaved({ kind: 'reload' }, fileName());
    return;
  }
  await loadPath(tab.path);
}

/** #145 «Закрыть все»: последовательное закрытие — грязная вкладка
 * спрашивает своим модалом, Отмена останавливает остаток серии. #147:
 * закрытие последней вкладки оставляет окну свежую чистую «Без названия»
 * (closeTabNow) — этот новорождённый слот не вкладка для закрытия, гнаться
 * за ним значило пересоздавать его вечно. Выживший единственный чистый
 * слот перестаёт быть вкладкой: «Закрыть все» возвращает окно к стартовому
 * экрану (#96), а не к полосе с одной пустой «Без названия». */
async function closeAllTabs(): Promise<void> {
  for (;;) {
    syncActiveIntoTabs();
    const target = docTabs.find((tb) => !(tb.id === activeTabId && pristine()));
    if (target === undefined) break;
    if (!(await closeTab(target.id))) return;
  }
  if (docTabs.length === 1 && docTabs[0].id === activeTabId && pristine() && activeExplicit) {
    activeExplicit = false;
    docTabs[0].explicit = false;
    refreshOpenFiles();
  }
}

/** Перетаскивание вкладок (владелец 2026-10-30): полоса прислала новый
 * порядок перечисленных вкладок — применяем его к docTabs; невидимый
 * слот (пустой авто-черновик, #157) едет в конец, он в порядке не
 * участвует. Ctrl+PgDn/PgUp ходят по соседям в этом же порядке. */
function reorderTabs(orderedIds: number[]): void {
  if (orderedIds.length === 0) return;
  syncActiveIntoTabs();
  const set = new Set(orderedIds);
  const ordered = orderedIds
    .map((id) => docTabs.find((tb) => tb.id === id))
    .filter((tb): tb is DocTab => tb !== undefined);
  docTabs = [...ordered, ...docTabs.filter((tb) => !set.has(tb.id))];
  refreshOpenFiles();
}

// Ctrl+Tab: the most recently used tab other than the active one (the
// VS Code-style MRU overlay stays a v2 candidate — the plain switch is
// the whole MVP behaviour).
function cycleTabs(): void {
  // #157: a hidden empty draft never takes the cycle — the switch would
  // land on a document the list does not show
  const next = tabMru.find(
    (x) => x !== activeTabId && docTabs.some((tb) => tb.id === x && tabListed(tb)),
  );
  if (next === undefined) return;
  activateTab(next);
}

// Open a file in THIS window (#11: always a tab of this window — the
// OS-level "which window" routing lives in Rust, in-window requests never
// spawn windows). A pristine untitled document takes the file's place; a
// file already open in a tab just activates it (Sublime/Notepad dedup
// canon, RESEARCH-OPEN-FILES-UX §11.7).
async function openPathBestWindow(path: string): Promise<void> {
  await openAsTab(path);
}

function normalizeTabPath(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase();
}

function applyLoaded(
  text: string,
  path: string | null,
  suggestedName?: string,
  opts?: {
    recent?: boolean;
    mode?: Mode;
    anchors?: { savedRaw: string; baseline?: string; fileEol?: 'lf' | 'crlf' };
  },
): void {
  // #178: a document landing from disk (open dialog, double-click, drop,
  // recents, cold start) enters the opening mode chosen in Settings — the
  // stored value wins over the window's current mode; that override is the
  // point of the setting. The mode is set BEFORE the load and without a
  // hand-over, so the file's own bytes go straight into the raw view and
  // nothing is parsed twice. Only the open paths and a tab's return name a
  // mode: tab reloads and Ctrl+N keep their own rules.
  if (opts?.mode !== undefined && opts.mode !== mode) setMode(opts.mode, { handover: false });
  const recent = opts?.recent !== false;
  // #179: a tab coming back brings the anchors of its own last save. A clean
  // tab keeps the original bytes, so a save that follows still writes them
  // verbatim; a dirty one also brings its clean reference — left to the timer
  // below, the reference would become the tab's unsaved text, and the next
  // save (or a late change notification's dirty check) would treat that text
  // as saved and write the disk copy over the edits
  const anchors = opts?.anchors;
  suppressChange = true;
  savedRaw = anchors ? anchors.savedRaw : text;
  // #180: the tab's file keeps its own line endings across parking; a load
  // from bytes detects them fresh (first CRLF wins — Notepad-era files are
  // uniform, and a lone CRLF in an LF file still says «Windows file»)
  fileEol = anchors?.fileEol ?? (text.includes('\r\n') ? 'crlf' : 'lf');
  // ...and the reference is set right here, not only by the anchor timer
  // below: «Сохранить» from a background tab's menu saves immediately after
  // the tab comes back, before that tick — with the reference still belonging
  // to the document that just left (round 4 of the #178 review)
  if (anchors?.baseline !== undefined) baseline = anchors.baseline;
  // the visual editor must not see the front-matter block (#33) nor the
  // #83 unparsed prefix; the raw source view keeps the front-matter as
  // part of the file text (the prefix stays hidden there too — it is
  // untouchable file-level state, byte-for-byte on save)
  const { frontMatter: fm, unparsedPrefix: up, body } = splitFrontMatter(text);
  frontMatter = fm;
  unparsedPrefix = up;
  // #68: image nodeViews resolve their display src (displaySrc) against the
  // document folder SYNCHRONOUSLY inside setMarkdown below — the path must
  // already be set, or every image keeps a raw relative src forever (the
  // nodeView only rebinds when its node changes)
  filePath = path;
  fileSuggestion = path === null ? (suggestedName ?? null) : null;
  if (contentOf(mode) === 'visual') {
    visual.setMarkdown(body);
    visualBodySynced = body;
  } else {
    // the visual editor still holds the PREVIOUS document — its memo must
    // not claim otherwise (see setMode)
    visualBodySynced = null;
    source?.setContent((fm ?? '') + body);
    // #62: a load while split must refresh the preview pane too
    if (mode === 'split') syncSplitPreview();
  }
  refreshFrontMatterView();
  // a new document invalidates the open search — close the bar quietly
  findBar.close();
  dirty = false;
  editedSinceSave = false;
  // #157: a load makes the slot a plain document — newFile claims the
  // explicitness back AFTER its own applyLoaded
  activeExplicit = false;
  window.clearTimeout(dirtyCheckTimer);
  // let programmatic editor updates land before unmasking change events
  window.clearTimeout(loadAnchorTimer);
  loadAnchorTimer = window.setTimeout(() => {
    suppressChange = false;
    baseline = anchors?.baseline ?? currentFullText();
    refreshChrome();
    reportDocState();
    toc.refresh();
    refreshOpenFiles();
    // #71: a document landing in this window puts the caret at its start
    // (file open, drop, Ctrl+N, __prosaOpen into a pristine window)
    focusActiveEditor();
  }, 0);
  // #96: every file that lands here (open, drop, save-as target) becomes
  // the most recent one on the start screen — a tab SWITCH is not a file
  // landing and must not churn the recent list
  if (recent && path !== null) {
    addRecent(path);
    startScreen.refreshRecent();
    // a real file context resets the «started writing» state — an empty
    // file honestly shows the start screen again
    els.app.classList.remove('writing');
  }
}

/**
 * #114 review BLOCK-2: a watchdog recovery draft is unsaved work on top of
 * the bytes the boot just loaded from disk. The clean anchors (savedRaw/
 * baseline) must stay with the FILE: anchoring them to the draft would let
 * a type-and-full-undo clear the dirty flag (content equal to the
 * "baseline" draft), and the file window would then close without a
 * question — silently losing the draft, the disk copy being stale.
 */
function applyRecovered(text: string, path: string | null): void {
  suppressChange = true;
  // the anchors of the document on disk (an untitled boot anchors to
  // emptiness) — captured before the draft lands in the editors
  const diskSavedRaw = savedRaw;
  const diskBaseline = currentFullText();
  const { frontMatter: fm, unparsedPrefix: up, body } = splitFrontMatter(text);
  frontMatter = fm;
  unparsedPrefix = up;
  filePath = path;
  fileSuggestion = null;
  if (contentOf(mode) === 'visual') {
    visual.setMarkdown(body);
    visualBodySynced = body;
  } else {
    visualBodySynced = null;
    source?.setContent((fm ?? '') + body);
    if (mode === 'split') syncSplitPreview();
  }
  refreshFrontMatterView();
  findBar.close();
  // the draft is unsaved work: the raw-bytes passthrough must not fire for
  // it, and the unsaved dot stays whatever the user does short of saving or
  // undoing all the way back to the disk state
  editedSinceSave = true;
  dirty = true;
  window.clearTimeout(dirtyCheckTimer);
  // cancel the boot load's pending anchor — it would fire after the draft
  // landed and anchor the clean state to the draft's serialization
  window.clearTimeout(loadAnchorTimer);
  loadAnchorTimer = window.setTimeout(() => {
    suppressChange = false;
    savedRaw = diskSavedRaw;
    baseline = diskBaseline;
    refreshChrome();
    reportDocState();
    toc.refresh();
    focusActiveEditor();
  }, 0);
}

/** `opening: true` — the path is being opened, not re-read: the document
 *  enters the opening mode (#178). A reload («Обновить») passes no flag and
 *  keeps the document's own mode. */
async function loadPath(path: string, opts?: { opening?: boolean }): Promise<boolean> {
  try {
    applyLoaded(
      await readTextFile(path),
      path,
      undefined,
      opts?.opening ? { mode: openingMode() } : undefined,
    );
    return true;
  } catch (err) {
    void message(`${t('openError')}: ${String(err)}`, { title: 'ProsaMD', kind: 'error' });
    // #96: a path that no longer opens drops off the start screen after
    // one honest attempt — no haunted entries
    removeRecent(path);
    startScreen.refreshRecent();
    return false;
  }
}

// OS files dragged onto the window arrive as ordinary HTML5 drops: Tauri's
// native drag-drop handler is disabled so that in-page drag-and-drop (block
// handles, text) works in WebView2 — see dragDropEnabled in tauri.conf.json.
// #146: every dropped markdown file opens; files dragged from Explorer may
// carry their file:/// URLs — the paths are recovered so saving works in
// place, contents are the fallback only.
async function openDroppedFiles(dt: DataTransfer, files: File[]): Promise<void> {
  if (inTauri) {
    const paths: string[] = [];
    for (const line of dt.getData('text/uri-list').trim().split('\n')) {
      if (!line.startsWith('file:')) continue;
      try {
        const path = decodeURIComponent(new URL(line).pathname).replace(/^\//, '');
        if (MD_PATH_RE.test(path)) paths.push(path);
      } catch {
        // a malformed entry — skip it, the contents fallback decides
      }
    }
    if (paths.length > 0) {
      for (const path of paths) await openPathBestWindow(path);
      return;
    }
  }
  // contents only: cannot be handed to another window — load here
  await openBrowserFiles(files);
}

async function openFile(): Promise<void> {
  if (!inTauri) {
    // browser build: the start screen's «Открыть файл» must not be a silent
    // no-op — same MD filter through a hidden file input; the contents land
    // as unsaved documents, exactly the drop path's semantics (#146: every
    // picked file, each its own tab)
    const files = await pickFilesBrowser();
    if (files.length > 0) await openBrowserFiles(files);
    return;
  }
  // #146: multi-select — the dialog returns every picked file; each opens
  // in this window (the dedup inside openAsTab just activates an already
  // open one)
  const picked = await openFileDialog({ multiple: true, directory: false, filters: MD_FILTER });
  if (picked === null) return;
  const paths = Array.isArray(picked) ? picked : [picked];
  for (const path of paths) await openPathBestWindow(path);
}

/** Browser-build stand-in for the native open dialog: a hidden file input
 *  with the same extensions as MD_FILTER (#146: multi-select). Resolves
 *  [] on a cancelled pick (the `cancel` event — Chromium/WebView2; a
 *  listener that never fires is harmless: the dangling promise has no
 *  cleanup to do). */
function pickFilesBrowser(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = '.md,.markdown,.mdown,.mkd,.txt';
    input.addEventListener('change', () => resolve(Array.from(input.files ?? [])), { once: true });
    input.addEventListener('cancel', () => resolve([]), { once: true });
    input.click();
  });
}

/** #146: open files by CONTENT (the browser build has no path to hand
 * anyone; the WebView2 drop path lands here too — an external OS drag
 * carries no uri-list, so only the bytes are reachable, #148). The first
 * file takes a pristine window's place, the rest become tabs — unsaved
 * drafts of their bytes, the drop path's semantics. With tabs an open
 * never discards anything (#148): the dirty document stays a tab, so no
 * discard-confirm is asked on any open path. */
async function openBrowserFiles(files: File[]): Promise<void> {
  if (files.length === 0) return;
  // #178: every file picked this way is being opened
  const openMode = openingMode();
  for (const file of files) {
    if (!MD_PATH_RE.test(file.name)) {
      void message(t('notMarkdown'), { title: 'ProsaMD', kind: 'info' });
      continue;
    }
    try {
      const text = await file.text();
      if (pristine()) {
        applyLoaded(text, null, file.name, { mode: openMode });
        continue;
      }
      syncActiveIntoTabs();
      activeTabId = nextTabId++;
      applyLoaded(text, null, file.name, { mode: openMode });
      touchMru(activeTabId);
    } catch (err) {
      void message(`${t('openError')}: ${String(err)}`, { title: 'ProsaMD', kind: 'error' });
    }
  }
  refreshOpenFiles();
}

async function saveFile(saveAs: boolean): Promise<void> {
  if (!inTauri) return;
  const current = currentFullText();
  // #33: a document whose content never left the last loaded/saved state
  // writes the original bytes back — no visual-mode reserialization, so
  // table padding and front-matter fences survive byte-for-byte
  const passthrough = !editedSinceSave || current === baseline;
  let md = passthrough ? savedRaw : current;
  // #180: a save with real edits writes the editors' LF-only serialization —
  // put the file's own CRLFs back so one letter fix does not rewrite every
  // line ending in the diff. The full-undo passthrough and the whole
  // untouched save keep savedRaw's bytes verbatim (converting those again
  // would double every \r — savedRaw already carries the file's endings).
  //
  // The composed text is NOT all LF: the #33 front-matter record and the
  // #83 unparsed prefix ride along as the file's raw bytes (a CRLF file
  // keeps its CRLFs inside them). A blind \n→\r\n would turn each of those
  // into \r\r\n (review BLOCK, round 1), so the pass runs twice: every \n
  // gains a \r, then every doubled \r collapses back — raw CRLF blocks
  // survive byte-exact while genuine LF becomes CRLF. No lookbehind: the
  // build targets engines without it (R-067).
  if (!passthrough && fileEol === 'crlf') md = md.replace(/\n/g, '\r\n').replace(/\r\r\n/g, '\r\n');
  let path = filePath;
  if (path === null || saveAs) {
    const defaultName = filePath === null ? (fileSuggestion ?? `${t('untitled')}.md`) : fileName();
    const picked = await saveFileDialog({ defaultPath: defaultName, filters: MD_FILTER });
    if (typeof picked !== 'string') return;
    path = picked;
  }
  try {
    await writeTextFile(path, md);
    savedRaw = md;
    baseline = current;
    filePath = path;
    dirty = false;
    editedSinceSave = false;
    window.clearTimeout(dirtyCheckTimer);
    // #96: a save-as target is a freshly opened document in the user's
    // mental model — it tops the start screen's recent list
    addRecent(path);
    startScreen.refreshRecent();
    refreshChrome();
    refreshOpenFiles();
    reportDocState();
  } catch (err) {
    void message(`${t('saveError')}: ${String(err)}`, { title: 'ProsaMD', kind: 'error' });
  }
}

// ---------- new document (Файл → Создать, Ctrl+N) ----------

// Ctrl+N: a new document is a new TAB of this window (#11/#109 — same as
// Notepad's new tab), never a window and never a replacement of unsaved
// work. The previous document keeps its own tab.
async function newFile(): Promise<void> {
  // #157: a pristine slot the app raised itself already IS a new document
  // — Ctrl+N claims it instead of spawning a phantom twin (an empty
  // untitled the list would hide, yet Ctrl+Tab would still visit it)
  if (activeExplicit || !pristine()) {
    syncActiveIntoTabs();
    activeTabId = nextTabId++;
  }
  applyLoaded('', null);
  activeExplicit = true;
  touchMru(activeTabId);
  // #96 owner scenario: «Начать писать = Новый файл» — creating a document
  // IS starting to write. The start screen would otherwise stay up on the
  // empty document it just created (a visible no-op); .writing hides it
  // while the document stays empty. Просмотр is not a writing mode — the
  // caret needs a real editor (applyLoaded already schedules the focus).
  if (mode === 'reading') setMode('visual');
  els.app.classList.add('writing');
  refreshOpenFiles();
}

// ---------- clipboard (Правка) ----------

// Native clipboard through the Tauri plugin — WebView2 blocks
// navigator.clipboard/execCommand paste behind a permission the shell never
// grants (same WebView2 trap class as the drag-and-drop fix). The browser
// fallback keeps `npm run dev` usable.
async function readClipboard(): Promise<string | null> {
  try {
    return inTauri ? await readClipboardText() : await navigator.clipboard.readText();
  } catch {
    if (inTauri) void message(t('clipboardError'), { title: 'ProsaMD', kind: 'error' });
    return null;
  }
}

async function writeClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (inTauri) await writeClipboardText(text);
    else await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (inTauri) void message(t('clipboardError'), { title: 'ProsaMD', kind: 'error' });
    return false;
  }
}

// #63: two-flavor write — text/html for Word/mailers with the markdown
// source as the plain-text fallback; the browser branch mirrors the plugin
// (Chromium packs both MIME flavors into the OS clipboard)
async function writeClipboardRich(html: string, plain: string): Promise<boolean> {
  try {
    if (inTauri) await writeClipboardHtml(html, plain);
    else
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plain], { type: 'text/plain' }),
        }),
      ]);
    return true;
  } catch {
    if (inTauri) void message(t('clipboardError'), { title: 'ProsaMD', kind: 'error' });
    return false;
  }
}

// ---------- mode-aware command dispatch for the menu bar ----------
// #66: the reading mode shares the visual editor but is read-only — the
// selection/copy commands work there, every editing command is a no-op
// (ProseMirror's `editable: false` only blocks DOM input, not dispatched
// commands, so the guard must live here).

function editUndoRedo(which: 'undo' | 'redo'): void {
  if (mode === 'visual') visual.undoRedo(which);
  else if (contentOf(mode) === 'source' && source) sourceUndoRedo(source.view, which);
}

function editSelectAll(): void {
  if (contentOf(mode) === 'visual') visual.selectAll();
  else if (source) sourceSelectAll(source.view);
}

function selectionText(): string {
  if (contentOf(mode) === 'visual') return visual.selectionText();
  return source ? sourceSelectionText(source.view) : '';
}

// #47: like Obsidian, copy/cut always carry markdown in the visual mode (the
// native Ctrl+C path already did — this unifies the menu and right-click
// panel with it); the source mode is raw markdown by nature
function copyPayload(): string {
  // #62 review r2: in split the user may have selected text in the preview
  // — but a readonly ProseMirror holds no focus (a mouse drag parks it on
  // <body>), so the SELECTION's location decides, not activeElement
  if (mode === 'split') {
    const sel = window.getSelection();
    const inPreview =
      sel !== null &&
      !sel.isCollapsed &&
      sel.anchorNode !== null &&
      els.visualPane.contains(sel.anchorNode);
    if (inPreview)
      return (
        visual.selectionMarkdown() ||
        visual.selectionText() ||
        domSelectionText()
      );
    return selectionText();
  }
  if (contentOf(mode) === 'visual') {
    // #142: in Просмотр a drag also parks focus outside ProseMirror and
    // the PM selection can lag behind the DOM one — the reader's visible
    // selection is the truth the right-click Copy panel acts on
    if (mode === 'reading')
      return visual.selectionMarkdown() || domSelectionText();
    return visual.selectionMarkdown() || selectionText();
  }
  return selectionText();
}

/** #142: the plain text of the live DOM selection — the fallback for the
 * readonly surfaces (Просмотр, split preview), where the ProseMirror
 * selection may not have followed the reader's drag. */
function domSelectionText(): string {
  const sel = window.getSelection();
  return sel !== null && !sel.isCollapsed ? sel.toString() : '';
}

async function editCopy(): Promise<void> {
  await writeClipboard(copyPayload());
}

async function editCut(): Promise<void> {
  if (mode === 'reading') return;
  if (await writeClipboard(copyPayload())) {
    if (mode === 'visual') visual.deleteSelection();
    else if (source) sourceDeleteSelection(source.view);
  }
}

// #63 «Копировать для Word»: rich-text flavor of the selection — or the whole
// document when nothing is selected. Ctrl+C stays markdown-only (#47); the
// HTML is built from the markdown source, so it matches what the visual mode
// renders, and skips front-matter (YAML has no Word meaning; the plain-text
// fallback keeps it)
async function editCopyForWord(): Promise<void> {
  const md = copyPayload() || currentFullText();
  if (!md.trim()) return;
  const { body } = splitFrontMatter(md);
  await writeClipboardRich(markdownToHtml(body), md);
}

// Markdown-aware in visual mode (pasted markdown renders), plain in source
async function editPaste(): Promise<void> {
  const text = await readClipboard();
  if (text === null || text === '') return;
  // #86: evaluate the pristine-untitled gate BEFORE the insertion lands
  const intoPristine = filePath === null && !dirty && currentFullText().trim() === '';
  if (mode === 'visual') visual.insertMarkdown(text);
  else if (contentOf(mode) === 'source' && source) sourceInsertText(source.view, text);
  if (intoPristine) schedulePasteAnchor();
}

function editBlock(id: BlockId): void {
  if (mode === 'visual') visual.applyBlock(id);
  else if (contentOf(mode) === 'source' && source) sourceSetBlock(source.view, id);
}

function editMark(id: MarkId): void {
  if (mode === 'visual') visual.toggleMark(id);
  else if (contentOf(mode) === 'source' && source) sourceToggleMark(source.view, id);
}

// ---------- line-level commands (#35 aliases: Obsidian / Word / Telegram) ----------

function editDeleteLine(): void {
  if (mode === 'visual') visual.deleteBlock();
  else if (contentOf(mode) === 'source' && source) sourceDeleteLines(source.view);
}

function editToggleTask(): void {
  if (mode === 'visual') visual.toggleTask();
  else if (contentOf(mode) === 'source' && source) sourceToggleTask(source.view);
}

function editClearFormatting(): void {
  if (mode === 'visual') visual.clearFormatting();
  else if (contentOf(mode) === 'source' && source) sourceClearFormatting(source.view);
}

function currentBlock(): BlockId | null {
  if (contentOf(mode) === 'visual') return visual.currentBlock();
  return source ? sourceCurrentBlock(source.view) : null;
}

function openExternal(url: string): void {
  if (inTauri) {
    void openUrl(url).catch((err) => {
      void message(String(err), { title: 'ProsaMD', kind: 'error' });
    });
  } else {
    window.open(url, '_blank', 'noreferrer');
  }
}

// ---------- TOC feature (#21) ----------

let tocToggleTimer = 0;
function applyTocFeature(): void {
  toc.setVisible(isFeatureEnabled('toc'));
  toc.refresh();
  // the toolbar toggle reflects the same feature flag (setFeatureEnabled
  // above fires the cross-listener event that lands here)
  els.btnToc.setAttribute('aria-pressed', String(isFeatureEnabled('toc')));
  // rc.7 (design review, cond. on split): the reserve changed the panes'
  // layout without firing any scroll event — re-measure CM and re-anchor
  // the split panes to where the code stands once the flight settles
  window.clearTimeout(tocToggleTimer);
  tocToggleTimer = window.setTimeout(() => {
    source?.view.requestMeasure();
    if (mode === 'split') syncSplitScroll('code');
  }, 300);
}

function toggleToc(): void {
  setFeatureEnabled('toc', !isFeatureEnabled('toc')); // listener applies it
}

let tocTimer: number | undefined;
function scheduleToc(): void {
  if (!toc.isVisible()) return;
  window.clearTimeout(tocTimer);
  tocTimer = window.setTimeout(() => toc.refresh(), 300);
}

let tocActiveQueued = false;
function queueTocActive(): void {
  if (tocActiveQueued || !toc.isVisible()) return;
  tocActiveQueued = true;
  requestAnimationFrame(() => {
    tocActiveQueued = false;
    toc.updateActive();
  });
}

// ---------- menu bar (#20) ----------

const sep = (): MenuSection['entries'][number] => ({ label: '', separator: true });

/** #97 (владелец 2026-10-30): «Файл → недавние» — плоский список вслед за
 * «Открыть…» (канон Typora; секции — фабрики, состав свежий при каждом
 * открытии). Имя — базовое; одноимённые различаются суффиксом папки, как
 * у табов; недавних нет — группа не занимает места вовсе. */
function recentMenuEntries(): MenuSection['entries'] {
  const recents = listRecent();
  if (recents.length === 0) return [];
  const names = recents.map((r) => r.path.split(/[\\/]/).pop() ?? r.path);
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n.toLowerCase(), (counts.get(n.toLowerCase()) ?? 0) + 1);
  return [
    sep(),
    ...recents.map((r, i) => {
      let label = names[i];
      if ((counts.get(label.toLowerCase()) ?? 0) > 1) {
        const dir = dirOf(r.path)?.split(/[\\/]/).pop();
        if (dir) label = `${label} · ${dir}`;
      }
      return { label, action: () => void openPathBestWindow(r.path) };
    }),
  ];
}

function buildMenuSections(): (() => MenuSection)[] {
  return [
    (): MenuSection => ({
      label: t('mFile'),
      altKey: 'KeyF',
      entries: [
        { label: t('newDoc'), hotkey: 'Ctrl+N', action: () => void newFile() },
        { label: t('open'), hotkey: 'Ctrl+O', action: () => void openFile() },
        ...recentMenuEntries(),
        sep(),
        { label: t('save'), hotkey: 'Ctrl+S', action: () => void saveFile(false) },
        { label: t('saveAs'), hotkey: 'Ctrl+Shift+S', action: () => void saveFile(true) },
        // #135: one save group, no hairline — «Сохранить в PDF…» (Windows
        // only, PM вариант А: the silent-PDF pipeline lives here; on
        // macOS/Linux and in the browser the print dialog itself offers
        // the PDF destination, a second item would duplicate the action)
        // sits right after «Сохранить как…»
        ...(printIsWindowsPipeline()
          ? [
              {
                label: t('savePdf'),
                hotkey: 'Ctrl+Shift+P',
                action: () => savePdfCurrentDocument(),
              },
            ]
          : []),
        // #135 (owner 2026-10-16): Ctrl+P is the print muscle memory — it
        // opens the real dialog (WebView2 print UI / system print sheet),
        // never saves a file silently
        { label: t('print'), hotkey: 'Ctrl+P', action: () => printSheetCurrentDocument() },
        sep(),
        // #134 (product review): the close path surfaces in the menu — it
        // goes through the OS close, the unsaved guard intercepts it
        // exactly like the × button / Ctrl+W
        { label: t('closeWindow'), hotkey: 'Ctrl+W', action: () => void currentWindow?.close().catch(() => {}) },
      ],
    }),
    (): MenuSection => ({
      label: t('mEdit'),
      altKey: 'KeyE',
      entries: [
        { label: t('undo'), hotkey: 'Ctrl+Z', action: () => editUndoRedo('undo') },
        { label: t('redo'), hotkey: 'Ctrl+Y', action: () => editUndoRedo('redo') },
        sep(),
        { label: t('cut'), hotkey: 'Ctrl+X', action: () => void editCut() },
        { label: t('copy'), hotkey: 'Ctrl+C', action: () => void editCopy() },
        { label: t('paste'), hotkey: 'Ctrl+V', action: () => void editPaste() },
        { label: t('copyForWord'), action: () => void editCopyForWord() },
        sep(),
        { label: t('findMenu'), hotkey: 'Ctrl+F', action: () => findBar.open(false) },
        { label: t('findReplaceMenu'), hotkey: 'Ctrl+H', action: () => findBar.open(true) },
        sep(),
        { label: t('selectAll'), hotkey: 'Ctrl+A', action: () => editSelectAll() },
        { label: t('deleteLine'), hotkey: 'Ctrl+D', action: () => editDeleteLine() },
      ],
    }),
    (): MenuSection => {
      const s = editorStrings(getLang());
      // one scan per open (source mode walks the doc to the cursor) — the
      // checkmarks re-read on the next open, which is when they're visible
      const current = currentBlock();
      const block = (id: BlockId, label: string, hotkey?: string) => ({
        label,
        hotkey,
        action: () => editBlock(id),
        checked: () => current === id,
      });
      return {
        label: t('mParagraph'),
        altKey: 'KeyP',
        entries: [
          block('h1', s.h1, 'Ctrl+1'),
          block('h2', s.h2, 'Ctrl+2'),
          block('h3', s.h3, 'Ctrl+3'),
          block('h4', s.h4, 'Ctrl+4'),
          block('h5', s.h5, 'Ctrl+5'),
          block('h6', s.h6, 'Ctrl+6'),
          block('text', s.text, 'Ctrl+0'),
          sep(),
          block('quote', s.quote, 'Ctrl+Shift+B / Ctrl+Shift+Q'),
          block('ul', s.bulletList, 'Ctrl+Alt+8 / Ctrl+Shift+L'),
          block('ol', s.orderedList, 'Ctrl+Alt+7'),
          block('code', s.codeBlock, 'Ctrl+Alt+C'),
          sep(),
          {
            label: t('taskToggle'),
            hotkey: 'Ctrl+L',
            action: () => editToggleTask(),
          },
        ],
      };
    },
    (): MenuSection => {
      const s = editorStrings(getLang());
      const mark = (id: MarkId, label: string, hotkey?: string) => ({
        label,
        hotkey,
        action: () => editMark(id),
      });
      return {
        label: t('mFormat'),
        altKey: 'KeyO',
        entries: [
          mark('bold', s.bold, 'Ctrl+B'),
          mark('italic', s.italic, 'Ctrl+I'),
          mark('strike', s.strikethrough, 'Ctrl+Shift+X'),
          mark('code', s.inlineCode, 'Ctrl+E / Ctrl+Shift+M'),
          sep(),
          mark('link', s.link, 'Ctrl+K'),
          { label: t('clearFormat'), hotkey: 'Ctrl+Shift+N', action: () => editClearFormatting() },
        ],
      };
    },
    (): MenuSection => ({
      label: t('mView'),
      altKey: 'KeyV',
      entries: [
        // #66/#110: Ctrl+/ flips Просмотр ↔ Редактирование; the entries
        // below pick a mode directly (the model is two-level, the menu
        // stays one flat list)
        { label: t('modeViewToggle'), hotkey: 'Ctrl+/', action: () => toggleMode() },
        { label: t('reading'), action: () => setMode('reading'), checked: () => mode === 'reading' },
        { label: t('visual'), action: () => setMode('visual'), checked: () => mode === 'visual' },
        { label: t('source'), action: () => setMode('source'), checked: () => mode === 'source' },
        { label: t('split'), action: () => setMode('split'), checked: () => mode === 'split' },
        sep(),
        // #172: the three modes — light/dark pin, system follows the OS
        {
          label: t('themeLight'),
          action: () => {
            setThemeMode('light');
            syncThemeSegments();
          },
          checked: () => themeMode() === 'light',
        },
        {
          label: t('themeDark'),
          action: () => {
            setThemeMode('dark');
            syncThemeSegments();
          },
          checked: () => themeMode() === 'dark',
        },
        {
          label: t('themeSystem'),
          action: () => {
            setThemeMode('system');
            syncThemeSegments();
          },
          checked: () => themeMode() === 'system',
        },
        sep(),
        // #25: zoom ladder (reset lives on Ctrl+Num0 — Ctrl+0 is the
        // "plain text" block command in both editing modes)
        { label: t('zoomIn'), hotkey: 'Ctrl+=', action: zoomIn },
        { label: t('zoomOut'), hotkey: 'Ctrl+−', action: zoomOut },
        { label: t('zoomReset'), hotkey: 'Ctrl+Num0', action: zoomReset },
        sep(),
        {
          label: t('tocTitle'),
          hotkey: 'Ctrl+Shift+1',
          action: () => toggleToc(),
          checked: () => isFeatureEnabled('toc'),
        },
        // #144: the open-files column toggle — next to the outline twin
        {
          label: t('openFilesTitle'),
          hotkey: 'Ctrl+Shift+2',
          action: () => {
            openFiles.toggle();
            refreshOpenFiles();
          },
          checked: () => openFiles.isShown(),
        },
      ],
    }),
    (): MenuSection => ({
      label: t('mHelp'),
      altKey: 'KeyH',
      entries: [
        { label: t('versionTip'), action: () => openAbout() },
        { label: t('settings'), hotkey: 'Ctrl+,', action: () => openSettings() },
        { label: t('whatsNew'), action: () => openWhatsNew(), badge: true },
        { label: t('hotkeys'), hotkey: 'F1', action: () => openHotkeys() },
        { label: t('checkUpdates'), action: () => void checkForUpdates(true) },
        sep(),
        { label: t('website'), action: () => openExternal('https://prosamd.ru') },
        { label: t('sourceCode'), action: () => openExternal('https://github.com/Wad-man/prosa') },
        // вариант А (гейт владельца 2026-10-16): the thank-you and the
        // feedback form join the site links — one external-links family
        { label: t('tipAuthor'), action: () => openExternal('https://pay.cloudtips.ru/p/4b326f7e') },
        { label: t('feedback'), action: () => openExternal('https://prosamd.ru/#feedback') },
      ],
    }),
  ];
}

// ---------- updates ----------

let updateBusy = false;
let appVersion = '';

// The Windows installer force-closes the app, so anything unsaved is lost;
// save first — silently when the doc has a path, via a dialog when untitled.
async function saveBeforeUpdate(): Promise<boolean> {
  if (!dirty) return true;
  if (filePath !== null) {
    await saveFile(false);
  } else {
    const save = await ask(t('updateSaveFirst'), { title: t('updateTitle'), kind: 'warning' });
    if (!save) return true; // user chose to discard explicitly
    await saveFile(true);
  }
  return !dirty; // a failed or cancelled save aborts the update
}

async function checkForUpdates(manual: boolean): Promise<void> {
  if (!inTauri || updateBusy) return;
  updateBusy = true;
  els.aboutCheck.disabled = true;
  try {
    // a .deb install has no in-app update path: the updater would download
    // the AppImage and die on install (#105 review); deb users install the
    // next package. APPIMAGE is set only inside an AppImage launch.
    try {
      if (!(await invoke<boolean>('is_updater_install'))) {
        if (manual) void message(t('updateDebPackage'), { title: 'ProsaMD', kind: 'info' });
        return;
      }
    } catch {
      // command unavailable — behave as before
    }
    let update: Awaited<ReturnType<typeof check>> = null;
    try {
      update = await check();
    } catch (err) {
      if (manual) {
        void message(`${t('updateCheckError')}: ${String(err)}`, { title: 'ProsaMD', kind: 'error' });
      }
      return;
    }
    if (update === null) {
      if (manual) void message(t('upToDate'), { title: 'ProsaMD', kind: 'info' });
      return;
    }
    const confirmed = await ask(t('updateAvailable').replace('{version}', update.version), {
      title: t('updateTitle'),
      kind: 'info',
    });
    if (!confirmed) return;
    // the installer force-closes every window — other unsaved documents die with them
    try {
      if (await invoke<boolean>('has_dirty_windows')) {
        const proceed = await ask(t('updateOtherDirty'), { title: t('updateTitle'), kind: 'warning' });
        if (!proceed) return;
      }
    } catch {
      // command unavailable — skip the cross-window check
    }
    if (!(await saveBeforeUpdate())) return;

    let received = 0;
    let total = 0;
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0;
          els.stVersion.textContent = t('updateDownloading');
        } else if (event.event === 'Progress') {
          received += event.data.chunkLength;
          const percent = total > 0 ? ` ${Math.floor((received / total) * 100)}%` : '';
          els.stVersion.textContent = `${t('updateDownloading')}${percent}`;
        } else {
          els.stVersion.textContent = t('updateInstalling');
        }
      });
      // on Windows the installer exits the app during install, so this
      // only runs on platforms where the process survives
      await relaunch();
    } catch (err) {
      void message(`${t('updateError')}: ${String(err)}`, { title: 'ProsaMD', kind: 'error' });
    }
  } finally {
    updateBusy = false;
    els.aboutCheck.disabled = false;
    if (appVersion) els.stVersion.textContent = `v${appVersion}`;
  }
}

// ---------- split preview sync (#62 MVP) ----------

/** Re-render the split preview from the source editor's raw text. Render
 * ONLY: the code pane still holds every byte a carve would cut out, so
 * adopting the carve's prefix/front-matter here would make currentFullText
 * glue those bytes back on top of the raw text — duplicating them on save
 * (review BLOCK). File-level state (unparsedPrefix) is recomputed on the
 * way OUT of the source-owned modes, exactly like leaving «Код».
 * replaceAll(…, flush) builds a fresh EditorState without a transaction,
 * so the visual change listener stays silent — no suppressChange needed
 * (review MINOR: the flag could swallow a real CM keystroke's dirty). */
function syncSplitPreview(): void {
  if (source === null) return;
  // review M4: the full preview replace can nudge its scrollTop (scroll
  // anchoring/height clamp) — that echo must not drive the CODE pane while
  // the user types there; arm the guard for the flight
  splitScrollGuard.el = els.visualPane;
  splitScrollGuard.until = performance.now() + 120;
  const { frontMatter: fm, body } = splitFrontMatter(source.getContent());
  // display-only bookkeeping: in split currentFullText() composes from the
  // source editor and ignores these
  frontMatter = fm;
  visual.setMarkdown(body);
  // the preview now holds exactly this body — keep the switch memo honest
  // (#154: split → visual must not re-parse what is already on screen)
  visualBodySynced = body;
  refreshFrontMatterView();
  // #62 (гейт 2026-10-15): the re-render changed the preview's heights —
  // re-anchor it to where the code stands before the eye notices the drift
  window.setTimeout(() => syncSplitScroll('code'), 60);
}

/** Live follow: a burst of typing collapses into one preview replace. */
let splitSyncTimer: number | undefined;
// true while a language switch rebuilds the visual editor (see onLangChanged)
let visualRebuilding = false;
function scheduleSplitSync(): void {
  window.clearTimeout(splitSyncTimer);
  splitSyncTimer = window.setTimeout(() => {
    // a language switch is rebuilding the visual editor right now — the
    // replace would land on the half-recreated Crepe (review r2 NIT)
    if (mode === 'split' && !visualRebuilding) syncSplitPreview();
  }, 250);
}

// ---------- #62: split scroll sync — «один скролл на обе колонки» ----------
// Owner gate 2026-10-15: scrolling either pane moves both. Anchor-based
// (heading tops on both sides, fraction interpolated between neighbours,
// proportional in the heading-less margins): a raw percent lock drifts on
// real documents — images, tables and wrapped lines make the panes'
// heights diverge. The preview's own scrollbar is hidden (styles.css): the
// code scrollbar is the pair's position indicator. Loop guard: scroll
// events from the pane we just drove are ignored for a short window —
// Chromium fires the programmatic set synchronously enough for it.

const SPLIT_SCROLL_GUARD_MS = 80;
const splitScrollGuard: { el: Element | null; until: number } = { el: null, until: 0 };

function codeHeadingTops(): number[] {
  const view = source?.view;
  if (!view || source === null) return [];
  const sc = view.scrollDOM;
  // document coords (lineBlockAt) → scroller space: the content's offset
  // inside the scroller is scroll-invariant ONLY together with + scrollTop
  // (the content moves up as the scroller scrolls down). lineBlockAt, NOT
  // coordsAtPos: CM virtualizes long documents and coordsAtPos returns
  // null outside the rendered viewport — holes in the anchor map would
  // misalign the panes
  const base =
    view.contentDOM.getBoundingClientRect().top -
    sc.getBoundingClientRect().top +
    sc.scrollTop;
  const tops: number[] = [];
  for (const h of sourceHeadings(source.getContent())) {
    tops.push(view.lineBlockAt(view.state.doc.line(h.line).from).top + base);
  }
  return tops;
}

const PREVIEW_HEADINGS = '.ProseMirror h1, .ProseMirror h2, .ProseMirror h3, .ProseMirror h4, .ProseMirror h5, .ProseMirror h6';
function previewHeadingTops(): number[] {
  const sc = els.visualPane;
  const base = sc.getBoundingClientRect().top - sc.scrollTop;
  const tops: number[] = [];
  for (const el of sc.querySelectorAll(PREVIEW_HEADINGS)) {
    tops.push(el.getBoundingClientRect().top - base);
  }
  return tops;
}

/** Which anchor a scroller's viewport top sits in: {i, f} — heading i
 *  (−1 = above the first), f = the fraction inside the i→i+1 span.
 *  The scroll END maps to the follower's end outright: CM's heightmap
 *  estimates can push the last anchor past the scrollable maximum, and a
 *  fractional tail there leaves the panes' bottoms visibly misaligned
 *  (owner audit 2026-10-15: «при скролле до конца граница текста должна
 *  быть примерно на одном уровне»). */
function anchorState(top: number, anchors: number[], maxTop: number): { i: number; f: number } {
  if (anchors.length === 0) return { i: -1, f: maxTop > 0 ? top / maxTop : 0 };
  // the END check comes first (review MINOR): a short document can hold its
  // only heading below the scrollable maximum — the ends must still align
  if (top >= maxTop) return { i: anchors.length - 1, f: 1 };
  if (top <= anchors[0]) return { i: -1, f: anchors[0] > 0 ? top / anchors[0] : 0 };
  let i = 0;
  while (i + 1 < anchors.length && anchors[i + 1] <= top) i++;
  const spanStart = anchors[i];
  const spanEnd = i + 1 < anchors.length ? anchors[i + 1] : Math.max(maxTop, spanStart + 1);
  const f = spanEnd > spanStart ? (top - spanStart) / (spanEnd - spanStart) : 0;
  return { i, f: Math.min(Math.max(f, 0), 1) };
}

function anchorTop(state: { i: number; f: number }, anchors: number[], maxTop: number): number {
  if (anchors.length === 0) return state.f * maxTop;
  if (state.i < 0) return state.f * anchors[0];
  const spanStart = anchors[state.i];
  const spanEnd = state.i + 1 < anchors.length ? anchors[state.i + 1] : Math.max(maxTop, spanStart + 1);
  return spanStart + state.f * (spanEnd - spanStart);
}

/** Drive the other pane from the one the user scrolled. from = 'code' also
 *  serves the post-re-render re-anchor (the code is the content owner). */
function syncSplitScroll(from: 'code' | 'preview'): void {
  if (mode !== 'split' || source === null) return;
  const codeSc = source.view.scrollDOM;
  const prevSc = els.visualPane;
  const driver = from === 'code' ? codeSc : prevSc;
  const follower = from === 'code' ? prevSc : codeSc;
  let fromAnchors = from === 'code' ? codeHeadingTops() : previewHeadingTops();
  let toAnchors = from === 'code' ? previewHeadingTops() : codeHeadingTops();
  // review M3: the ATX scan and the rendered DOM count headings differently
  // (front-matter '#' comments, setext, headings inside quotes/lists) — a
  // length mismatch pairs the anchors shifted and drives the panes apart;
  // fall back to proportional the way a heading-less document does
  if (fromAnchors.length !== toAnchors.length) {
    fromAnchors = [];
    toAnchors = [];
  }
  const fromMax = driver.scrollHeight - driver.clientHeight;
  const toMax = follower.scrollHeight - follower.clientHeight;
  if (fromMax <= 0 && toMax <= 0) return;
  const state = anchorState(driver.scrollTop, fromAnchors, Math.max(fromMax, 1));
  const expected = anchorTop(state, toAnchors, Math.max(toMax, 1));
  // idempotence: if the follower already sits at the mapped position, do
  // nothing — a late echo of our own programmatic scroll (or of a smooth
  // glide) must not start a reverse chain
  if (Math.abs(follower.scrollTop - expected) <= 2) return;
  follower.scrollTop = expected;
  splitScrollGuard.el = follower;
  splitScrollGuard.until = performance.now() + SPLIT_SCROLL_GUARD_MS;
}

/** The scroll listeners (capture — CM scrolls inside its own .cm-scroller,
 *  the preview pane is its own scroller); see els wiring in init. */
function handleSplitScrollEvent(target: Element): void {
  if (mode !== 'split' || visualRebuilding) return;
  // only the panes' own vertical scrollers drive the pair — a horizontal
  // scroll inside a preview table/code block is not a document position
  // (review MINOR)
  const isPreviewScroller = target === els.visualPane;
  const isCodeScroller = source !== null && target === source.view.scrollDOM;
  if (!isPreviewScroller && !isCodeScroller) return;
  if (performance.now() < splitScrollGuard.until && splitScrollGuard.el === target) return;
  syncSplitScroll(isPreviewScroller ? 'preview' : 'code');
}

/** The raw view's change listener — one wiring for setMode's hand-over and
 *  for the on-demand creation below. */
function onSourceDocChanged(): void {
  markDirty();
  scheduleToc();
  findBar.notifyDocChanged();
  // #62: in split the preview follows the code with a short debounce
  if (mode === 'split') scheduleSplitSync();
}

/** The raw view exists from the first time a document needs it. */
function ensureSourceEditor(raw: string): void {
  if (source === null) source = new SourceEditor(els.sourcePane, raw, onSourceDocChanged);
  else source.setContent(raw);
}

/** `handover: false` — the slot is about to receive another document (#178):
 *  applyLoaded replaces every piece of content state the hand-over carries
 *  across (both editors, front-matter, the #154 memo), so converting the
 *  outgoing document would only cost a parse or a preview render. The raw
 *  view still has to exist — it is created on demand. */
function setMode(next: Mode, opts?: { handover?: boolean }): void {
  // reading ↔ visual stays in the same pane and instance: no content
  // hand-over, no re-parse — the document (and its dirty state) is untouched.
  // source ↔ split keeps the same content owner (the source editor); only
  // the visibility of the preview pane changes.
  // Same-mode calls still normalize the UI classes below.
  const handover = opts?.handover !== false;
  if (!handover && contentOf(next) === 'source' && source === null) {
    ensureSourceEditor('');
  } else if (handover && contentOf(next) !== contentOf(mode)) {
    const md = currentFullText();
    suppressChange = true;
    if (contentOf(next) === 'source') {
      // the raw view shows the whole file — front-matter included, but NOT
      // the #83 unparsed prefix (hidden file-level state; currentFullText
      // re-attaches it on top of whatever the source editor holds). The
      // slice inverts withSeparator exactly: when the prefix ends at EOF
      // (no newline), the composed text carries one injected separator
      // byte — skip it, or the source view gains a phantom leading blank
      // line and saves drift from the visual mode by one byte
      let raw = md;
      if (unparsedPrefix !== null) {
        raw = md.slice(unparsedPrefix.length);
        if (!unparsedPrefix.endsWith('\n') && raw.startsWith('\n')) raw = raw.slice(1);
      }
      ensureSourceEditor(raw);
      // leaving the visual side: its editor still holds exactly this body —
      // remember it so a no-edit round-trip back does not re-parse (#154)
      visualBodySynced = splitFrontMatter(md).body;
      if (next === 'split') {
        // the preview must show the same document the code now holds —
        // render-only (syncSplitPreview does not touch file-level state)
        syncSplitPreview();
      }
    } else {
      // leaving the raw view (source or split): re-split — the
      // front-matter may have been edited (or removed, or gained a blank
      // line) as plain text. The prefix is prepended by currentFullText,
      // so a still-blank-lined block re-carves as the prefix and survives
      // byte-for-byte
      const { frontMatter: fm, unparsedPrefix: up, body } = splitFrontMatter(md);
      frontMatter = fm;
      unparsedPrefix = up;
      // #154: entering the visual side re-parses only when the body really
      // changed while the raw view owned the document — an unchanged
      // round-trip must not re-mount Crepe (K6 leak, P4 stall)
      if (body !== visualBodySynced) {
        visual.setMarkdown(body);
        visualBodySynced = body;
      }
      refreshFrontMatterView();
    }
    window.setTimeout(() => {
      suppressChange = false;
    }, 0);
  } else if (handover && next === 'split' && mode !== 'split') {
    // source → split: the preview pane was hidden and may hold a stale or
    // empty document — bring it up to date with the code
    syncSplitPreview();
  }
  mode = next;
  if (mode !== 'reading') lastEditMode = mode;
  // reading and the split preview share the read-only render
  visual.setReadonly(mode === 'reading' || mode === 'split');
  els.visualPane.classList.toggle('active', paneOf(mode) === 'visual' || mode === 'split');
  els.sourcePane.classList.toggle('active', contentOf(mode) === 'source');
  // #110 (Б2, гейт 2026-10-15): one control — Просмотр first-class, the
  // editing ways beside it; every cell is always clickable, the dot marks
  // where Ctrl+/ returns
  els.btnReading.classList.toggle('active', mode === 'reading');
  els.btnReading.setAttribute('aria-selected', String(mode === 'reading'));
  const submodes: [HTMLButtonElement, Mode][] = [
    [els.btnVisual, 'visual'],
    [els.btnSource, 'source'],
    [els.btnSplit, 'split'],
  ];
  for (const [btn, m] of submodes) {
    btn.classList.toggle('active', mode === m);
    btn.setAttribute('aria-selected', String(mode === m));
    btn.classList.toggle('return-dot', mode === 'reading' && lastEditMode === m);
  }
  els.modeSwitch.dataset.active = mode;
  els.app.dataset.mode = mode;
  refreshEmptyHintText();
  // review M2 + NIT: after dataset.mode — the split grid flips with the
  // attribute, so measuring before it would read the old layout; the active
  // scroller changed too (code mode measures .cm-scroller, not the hidden
  // visual pane) and the hug seat moves with the mode's content column
  toc.remeasure();
  if (mode === 'visual') visual.focus();
  else if (contentOf(mode) === 'source') source?.focus();
  // reading: no caret anywhere — and ProseMirror only mirrors a read-only
  // selection (mouse drag, Ctrl+A) when focus is not parked on some other
  // element such as the mode button that was just clicked
  else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  refreshChrome();
  // heading sources differ per mode (live DOM vs text scan)
  toc.refresh();
  // #32: the open search follows into the now-active pane (and picks up
  // the read-only replace lock of the reading mode)
  findBar.reattach();
}

/** Ctrl+ /: flip Просмотр ↔ Редактирование — the switch's keyboard twin
 * (#110); the editing side returns to the last used submode. */
function toggleMode(): void {
  setMode(mode === 'reading' ? lastEditMode : 'reading');
}

// ---------- modals ----------

let modalReturnFocus: HTMLElement | null = null;

function activeModalOverlay(): HTMLElement | null {
  if (!els.aboutOverlay.hidden) return els.aboutOverlay;
  if (!els.closeOverlay.hidden) return els.closeOverlay;
  if (!els.hotkeysOverlay.hidden) return els.hotkeysOverlay;
  if (!els.settingsOverlay.hidden) return els.settingsOverlay;
  if (!els.whatsnewOverlay.hidden) return els.whatsnewOverlay;
  return null;
}

function showModal(overlay: HTMLElement, initialFocus: HTMLElement): void {
  modalReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  overlay.hidden = false;
  initialFocus.focus();
}

function hideModal(overlay: HTMLElement): void {
  overlay.hidden = true;
  const back = modalReturnFocus;
  modalReturnFocus = null;
  // the return-focus node can be gone (e.g. the language switch rebuilt
  // the visual editor while the dialog was open) — fall back to the
  // editor of the current mode instead of dropping focus on <body>.
  // #120: a dialog opened from a MENU captured <body> as the return
  // target (the menu item was already detached by then) — body is
  // "connected", so the old guard happily focused it and keystrokes went
  // nowhere; body is never a meaningful return target, treat it as absent
  if (back && back.isConnected && back !== document.body) back.focus();
  else if (mode !== 'reading') focusActiveEditor();
  else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

// the focusable set shared by Tab trapping and arrow-key navigation
function modalFocusables(overlay: HTMLElement): HTMLElement[] {
  return Array.from(
    overlay.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'),
  ).filter((el) => el.offsetParent !== null);
}

// keep Tab cycling inside the open dialog
function trapTabKey(overlay: HTMLElement, e: KeyboardEvent): void {
  const focusable = modalFocusables(overlay);
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

// native Windows dialogs move focus between buttons with arrow keys — mirror
// that; with a single focusable (the hotkeys dialog) arrows stay native
// (with focus on the dialog card they are a no-op — the scrollable list is a
// descendant, not an ancestor, so keyboard scrolling needs the wheel)
function moveModalFocus(overlay: HTMLElement, e: KeyboardEvent): void {
  const focusable = modalFocusables(overlay);
  if (focusable.length < 2) return;
  const backward = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
  const index = focusable.findIndex((el) => el === document.activeElement);
  const next =
    index === -1
      ? focusable[backward ? focusable.length - 1 : 0]
      : focusable[(index + (backward ? -1 : 1) + focusable.length) % focusable.length];
  e.preventDefault();
  next.focus();
}

function refreshAboutVersion(): void {
  els.aboutVersion.textContent = appVersion ? `${t('versionWord')} ${appVersion}` : '';
}

function openAbout(): void {
  refreshAboutVersion();
  // focus the dialog card, not the × button: a keyboard-opened dialog would
  // otherwise show the close button as hovered (focus-visible tooltip/outline)
  showModal(els.aboutOverlay, els.aboutModal);
}

// ---------- hotkeys dialog ----------

/**
 * Builds the shortcuts list from the live menu sections — the menu is the
 * single source of truth, so a new hotkey shows up here automatically.
 * Sections with no hotkey-carrying entries are skipped; the Alt-accelerators
 * (menu opening) are listed first as their own group.
 */
function buildHotkeysBody(): void {
  const body = els.hotkeysBody;
  body.replaceChildren();
  const sections = buildMenuSections().map((make) => make());

  const menu = document.createElement('section');
  menu.className = 'hk-group';
  const menuTitle = document.createElement('h3');
  menuTitle.textContent = t('menuBar');
  menu.append(menuTitle);
  for (const s of sections) {
    if (!s.altKey) continue;
    menu.append(hkRow(s.label, `Alt+${s.altKey.replace('Key', '')}`));
  }
  body.append(menu);

  for (const s of sections) {
    const group = document.createElement('section');
    group.className = 'hk-group';
    const title = document.createElement('h3');
    title.textContent = s.label;
    group.append(title);
    let rows = 0;
    for (const entry of s.entries) {
      if (entry.separator || !entry.hotkey) continue;
      group.append(hkRow(entry.label, entry.hotkey));
      rows++;
    }
    if (rows > 0) body.append(group);
  }

  // online help (#107): the dialog is a help window — the shortcut list
  // plus a link out to the site docs; opens in the system browser
  const link = document.createElement('a');
  link.className = 'hk-online';
  link.href = HELP_URL;
  link.textContent = t('helpOnline');
  link.addEventListener('click', (e) => {
    e.preventDefault();
    openExternal(HELP_URL);
  });
  body.append(link);
}

function hkRow(label: string, hotkey: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hk-row';
  const what = document.createElement('span');
  what.textContent = label;
  const keys = document.createElement('kbd');
  keys.className = 'hk-kbd';
  keys.textContent = hotkey;
  row.append(what, keys);
  return row;
}

function openHotkeys(): void {
  // titled "Help" (#107): the window carries the shortcut list plus the
  // online-help link, not shortcuts alone
  els.hotkeysTitle.textContent = t('help');
  buildHotkeysBody();
  showModal(els.hotkeysOverlay, els.hotkeysModal);
}

// ---------- settings dialog (#87, #88) ----------

/** Opens the Settings dialog. Unlike the hotkeys dialog its content is not
 * rebuilt per open — texts and the pressed language mark are maintained by
 * applyStaticTexts, so they already follow any live language switch (even
 * one made from inside the dialog itself). */
function openSettings(): void {
  showModal(els.settingsOverlay, els.settingsModal);
}

/** Both theme controls mirror the live mode — the Settings segments (#172)
 *  and the toolbar switch (#174); runs after any mode change and from
 *  applyStaticTexts, so neither a live language switch nor a theme switch
 *  from any entry point can desync either control. */
function syncThemeSegments(): void {
  const mode = themeMode();
  els.settingsThemeLight.setAttribute('aria-pressed', String(mode === 'light'));
  els.settingsThemeDark.setAttribute('aria-pressed', String(mode === 'dark'));
  els.settingsThemeSystem.setAttribute('aria-pressed', String(mode === 'system'));
  els.themeSwitch.dataset.active = mode;
  const cells: [HTMLButtonElement, string][] = [
    [els.btnThemeLight, 'light'],
    [els.btnThemeDark, 'dark'],
    [els.btnThemeSystem, 'system'],
  ];
  for (const [btn, m] of cells) {
    btn.classList.toggle('active', mode === m);
    btn.setAttribute('aria-selected', String(mode === m));
  }
}

/** #178: the opening-mode segments mirror the stored value — a fresh press
 *  and a live language switch (applyStaticTexts) both land here. */
function syncModeSegments(): void {
  const mode = openingMode();
  els.settingsModeReading.setAttribute('aria-pressed', String(mode === 'reading'));
  els.settingsModeVisual.setAttribute('aria-pressed', String(mode === 'visual'));
  els.settingsModeSource.setAttribute('aria-pressed', String(mode === 'source'));
  els.settingsModeSplit.setAttribute('aria-pressed', String(mode === 'split'));
}

// ---------- what's new dialog (#37) ----------

/** Opens the «What's new» modal: the current release's summary plus a link
 * out to the full changelog. Merely opening it marks the version viewed —
 * the Help-menu dot goes out even if the dialog is closed immediately
 * (per spec). */
function openWhatsNew(): void {
  els.whatsnewTitle.textContent = t('whatsNew');
  els.whatsnewVersion.textContent = appVersion ? `v${appVersion}` : '';
  els.whatsnewList.replaceChildren(
    ...whatsNewItems(getLang()).map((line) => {
      const li = document.createElement('li');
      li.textContent = line;
      return li;
    }),
  );
  els.whatsnewLink.href = `${CHANGELOG_URL}?from=prosamd${appVersion ? `&v=${encodeURIComponent(appVersion)}` : ''}`;
  els.whatsnewLink.textContent = t('changelogFull');
  markWhatsNewSeen(appVersion);
  menuBar.setBadge('KeyH', false);
  showModal(els.whatsnewOverlay, els.whatsnewModal);
}

// ---------- print (#24) ----------

/** The whole document — front-matter and the #83 prefix are metadata and
 * never reach the paper (the print commands split them back out, same as
 * Copy-for-Word). An empty document prints a blank sheet: every save /
 * print command offers its dialog (#135, owner 2026-10-16). */
function savePdfCurrentDocument(): void {
  void savePdfDocument(currentFullText(), fileName()).catch((err: unknown) => {
    void message(`${savePdfErrorLabel()}: ${String(err)}`, { title: 'ProsaMD', kind: 'error' });
  });
}

function printSheetCurrentDocument(): void {
  void printSheetDocument(currentFullText()).catch((err: unknown) => {
    void message(`${printErrorLabel()}: ${String(err)}`, { title: 'ProsaMD', kind: 'error' });
  });
}

// ---------- window close guard ----------

let forceClose = false;

function closeWindow(): void {
  forceClose = true;
  void currentWindow?.close().catch(() => {});
}

// #143: one #close-overlay modal serves every unsaved-changes ask — the
// window close, a dirty tab's × and a tab's «Обновить». A single document
// names itself with the window-close wording the owner asked for; several
// dirty tabs get the plural form and «Сохранить все». The ask resolves
// true when the action may proceed (saved or discarded), false on Отмена
// or a save that did not land.
type CloseAsk = { kind: 'window' } | { kind: 'tab'; id: number } | { kind: 'reload' };
let closeAsk: CloseAsk | null = null;
let closeAskSettle: ((proceed: boolean) => void) | null = null;

function askUnsaved(kind: CloseAsk, name: string, count = 1): Promise<boolean> {
  closeAsk = kind;
  els.ccText.textContent =
    count > 1
      ? t('closeQuestionMany').replace('{n}', String(count))
      : t('closeQuestion').replace('{name}', name);
  els.ccSave.textContent = count > 1 ? t('saveAll') : t('save');
  showModal(els.closeOverlay, els.ccSave);
  return new Promise<boolean>((settle) => {
    closeAskSettle = settle;
  });
}

function settleCloseAsk(proceed: boolean): void {
  const settle = closeAskSettle;
  closeAsk = null;
  closeAskSettle = null;
  hideModal(els.closeOverlay);
  settle?.(proceed);
}

/** The modal's «Сохранить» / «Не сохранять» (Отмена is ccCancel's own). */
async function answerCloseAsk(save: boolean): Promise<void> {
  const ask = closeAsk;
  if (ask === null) {
    settleCloseAsk(false);
    return;
  }
  if (ask.kind === 'tab') {
    // the tab was activated when the ask opened — the save is the plain
    // document-centric saveFile (untitled goes through «Сохранить как»);
    // a cancelled dialog keeps the dirty flag, i.e. the close aborts
    if (save && !(await saveActiveForClose())) return settleCloseAsk(false);
    settleCloseAsk(true);
    closeTabNow(ask.id);
    return;
  }
  if (ask.kind === 'reload') {
    if (save && !(await saveActiveForClose())) return settleCloseAsk(false);
    settleCloseAsk(true);
    void reloadActiveFromDisk();
    return;
  }
  // window: save every dirty tab first — a cancelled «Сохранить как» or a
  // failed write keeps the window open
  if (save && !(await saveAllDirtyTabs())) return settleCloseAsk(false);
  settleCloseAsk(true);
  closeWindow();
}

async function saveActiveForClose(): Promise<boolean> {
  await saveFile(filePath === null);
  return !activeUnsaved();
}

/** #143: sequential save of every dirty tab (the window close asks about
 * them all at once). A tab that stayed dirty after its saveFile (cancel,
 * write error) aborts the run — the window stays. */
async function saveAllDirtyTabs(): Promise<boolean> {
  for (;;) {
    syncActiveIntoTabs();
    const next = docTabs.find((tb) => tb.unsaved);
    if (next === undefined) return true;
    if (next.id !== activeTabId) activateTab(next.id);
    await saveFile(filePath === null);
    syncActiveIntoTabs();
    if (docTabs.find((tb) => tb.id === next.id)?.unsaved) return false;
  }
}

/** #145 «Обновить»: re-read the active tab's file from disk (the ask
 * opened with the tab already active). */
async function reloadActiveFromDisk(): Promise<void> {
  if (filePath !== null) await loadPath(filePath);
}

/** #70: an outline mouse with the right button filled (Lucide "mouse"
 * geometry, MIT — the same stroke style as the toolbar icons). The fill is
 * currentColor, so it follows the kbd text color in both themes. */
function formatKbdIcon(): string {
  const label = t('formatMouse');
  return (
    `<svg class="icon-mouse" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round" role="img" ` +
    `aria-label="${label}">` +
    `<rect x="5" y="2" width="14" height="20" rx="7"/>` +
    `<path d="M5 9h14"/>` +
    `<path d="M12 2v7"/>` +
    `<path d="M12 12v3"/>` +
    `<path d="M12 2a7 7 0 0 1 7 7H12Z" fill="currentColor" stroke="none"/>` +
    `</svg>`
  );
}

// #131-4: Просмотр cannot write — its empty-document line says so instead
// of the editing invitation (which moved one line under the caret, #130)
function refreshEmptyHintText(): void {
  els.ehLine.textContent = mode === 'reading' ? t('emptyDropReading') : t('emptyDrop');
}

function applyStaticTexts(): void {
  document.documentElement.lang = getLang();
  document.getElementById('toolbar')?.setAttribute('aria-label', t('toolbar'));
  els.menubar.setAttribute('aria-label', t('menuBar'));
  els.modeSwitch.setAttribute('aria-label', t('modeToggle'));
  refreshEmptyHintText();
  els.ehPaste.textContent = t('ehPaste');
  els.ehMode.textContent = t('ehMode');
  els.ehSettings.textContent = t('ehSettings');
  els.ehAllKeys.textContent = t('ehAllKeys');
  // #70: the «ПКМ/RMB» abbreviation is a mouse glyph with the right button
  // filled — a pictogram reads without translation; the kbd keeps the
  // abbreviated text as visually-hidden copy for screen readers
  els.ehFormatKbd.innerHTML = `<span class="sr-only">${t('formatKbd')}</span>${formatKbdIcon()}`;
  els.ehFormatKbd.title = t('formatMouse');
  els.ehFormat.textContent = t('formatPanel');

  const tip = (el: HTMLElement, text: string): void => el.setAttribute('data-tip', text);
  // #110: only the top switch carries the hotkey — Ctrl+/ flips
  // Просмотр ↔ Редактирование; the submode segment is picked with the mouse
  tip(els.btnReading, `${t('reading')} · Ctrl+/ · Alt+1`);
  tip(els.btnVisual, `${t('visual')} · Alt+2`);
  tip(els.btnSource, `${t('source')} · Alt+3`);
  tip(els.btnSplit, `${t('split')} · Alt+4`);
  els.btnReading.setAttribute('aria-label', t('reading'));
  els.btnVisual.setAttribute('aria-label', t('visual'));
  els.btnSource.setAttribute('aria-label', t('source'));
  els.btnSplit.setAttribute('aria-label', t('split'));
  // #174: the toolbar switch — icons carry the mode, tooltips name it
  els.themeSwitch.setAttribute('aria-label', t('settingsThemeSection'));
  tip(els.btnThemeLight, t('themeLight'));
  tip(els.btnThemeDark, t('themeDark'));
  tip(els.btnThemeSystem, t('themeSystem'));
  els.btnThemeLight.setAttribute('aria-label', t('themeLight'));
  els.btnThemeDark.setAttribute('aria-label', t('themeDark'));
  els.btnThemeSystem.setAttribute('aria-label', t('themeSystem'));

  els.stPath.textContent = filePath ?? t('untitled');
  els.stVersion.title = t('versionTip');
  els.stVersion.setAttribute('aria-label', t('versionTip'));
  tip(els.btnToc, `${t('tocTitle')} · Ctrl+Shift+1`);
  els.btnToc.setAttribute('aria-label', `${t('tocTitle')} · Ctrl+Shift+1`);
  // #144: the left column's twin of the outline toggle
  tip(els.btnOpenFiles, `${t('openFilesTitle')} · Ctrl+Shift+2`);
  els.btnOpenFiles.setAttribute('aria-label', `${t('openFilesTitle')} · Ctrl+Shift+2`);
  // #23: the shortcuts list is one click away in the statusbar; the tip
  // carries the F1 binding (the menu entry lists it too)
  tip(els.stHotkeys, `${t('help')} · F1`);
  els.stHotkeys.setAttribute('aria-label', `${t('help')} · F1`);
  // #31: the 7px modified dot gets a name on hover
  tip(els.stModified, t('unsaved'));
  els.stModified.setAttribute('aria-label', t('unsaved'));

  els.aboutModal.setAttribute('aria-label', t('versionTip'));
  els.aboutDesc.textContent = t('aboutDesc');
  els.aboutLicense.textContent = t('licenseLink');
  els.aboutCheck.textContent = t('checkUpdates');
  els.aboutClose.setAttribute('aria-label', t('closeTip'));
  tip(els.aboutClose, t('closeTip'));
  els.hotkeysClose.setAttribute('aria-label', t('closeTip'));
  tip(els.hotkeysClose, t('closeTip'));
  els.settingsTitle.textContent = t('settingsTitle');
  els.settingsLangLabel.textContent = t('settingsLangSection');
  els.settingsLangRu.textContent = t('langRu');
  els.settingsLangEn.textContent = t('langEn');
  els.settingsLangZh.textContent = t('langZh');
  els.settingsThemeLabel.textContent = t('settingsThemeSection');
  els.settingsThemeLight.textContent = t('themeLight');
  els.settingsThemeDark.textContent = t('themeDark');
  els.settingsThemeSystem.textContent = t('themeSystem');
  // the pressed mark rides along — a menu/toolbar switch must not desync
  // the segments while the dialog is open
  syncThemeSegments();
  els.settingsModeLabel.textContent = t('settingsModeSection');
  // #178: segment labels are the mode names themselves
  els.settingsModeReading.textContent = t('reading');
  els.settingsModeVisual.textContent = t('visual');
  els.settingsModeSource.textContent = t('source');
  els.settingsModeSplit.textContent = t('split');
  syncModeSegments();
  els.settingsUpdatesLabel.textContent = t('settingsUpdatesSection');
  els.settingsUpdatesAutoLabel.textContent = t('updatesAuto');
  // the checked mark rides along so a live language switch cannot desync it
  els.settingsUpdatesAuto.checked = autoUpdateEnabled();
  // the pressed button mirrors the live language (#88)
  els.settingsLangRu.setAttribute('aria-pressed', String(getLang() === 'ru'));
  els.settingsLangEn.setAttribute('aria-pressed', String(getLang() === 'en'));
  els.settingsLangZh.setAttribute('aria-pressed', String(getLang() === 'zh'));
  els.settingsClose.setAttribute('aria-label', t('closeTip'));
  tip(els.settingsClose, t('closeTip'));
  els.ccDontSave.textContent = t('dontSave');
  els.ccCancel.textContent = t('cancel');
  els.ccSave.textContent = t('save');
  refreshAboutVersion();
  // section labels and TOC strings are re-read from the dictionaries at
  // render time, so a rebuild re-localizes them
  menuBar.relabel();
  toc.relabel();
  openFiles.relabel();
  // QA rc.3: живая смена языка перелокализует и статические строки полосы
  // (aria-label, тултип «+»); имена табов перерисуются refreshOpenFiles ниже
  tabStrip.relabel();
  refreshOpenFiles();
  // #96: the start screen's buttons follow a live language switch too
  startScreen.relabel();
  // #32: the find bar (a no-op before its first open)
  findBar.relabel();
}

// source-mode aliases mirroring the visual editor's Milkdown keymap
// (Ctrl+1..6/0, Ctrl+Shift+B, Ctrl+Alt+7/8/C, Ctrl+B/I/E/K); returns true
// when the combo was consumed. NOT overlap-free with CodeMirror's keymaps:
// defaultKeymap also binds Mod-/ (toggleComment) and Mod-i
// (selectParentSyntax) — both are swallowed in source.ts with a
// high-precedence keymap so they can't fire before these aliases run.
function sourceHotkey(code: string, shift: boolean, alt: boolean): boolean {
  if (!source) return false;
  if (!shift && !alt && /^Digit[0-6]$/.test(code)) {
    const id = (code === 'Digit0' ? 'text' : `h${Number(code.slice(5))}`) as `h${1 | 2 | 3 | 4 | 5 | 6}`;
    sourceSetBlock(source.view, id);
  } else if (shift && !alt && code === 'KeyB') {
    sourceSetBlock(source.view, 'quote');
  } else if (!shift && alt && code === 'Digit7') {
    sourceSetBlock(source.view, 'ol');
  } else if (!shift && alt && code === 'Digit8') {
    sourceSetBlock(source.view, 'ul');
  } else if (!shift && alt && code === 'KeyC') {
    sourceSetBlock(source.view, 'code');
  } else if (!shift && !alt && code === 'KeyB') {
    sourceToggleMark(source.view, 'bold');
  } else if (!shift && !alt && code === 'KeyI') {
    sourceToggleMark(source.view, 'italic');
  } else if (!shift && !alt && code === 'KeyE') {
    sourceToggleMark(source.view, 'code');
  } else if (!shift && !alt && code === 'KeyK') {
    sourceToggleMark(source.view, 'link');
  } else {
    return false;
  }
  return true;
}

async function init(): Promise<void> {
  // #25: apply the persisted zoom before the first meaningful paint
  initZoom();
  // #68: the visual editor's image layer (display resolution + paste/drop
  // persistence) resolves against this window's document folder
  setImageContext({
    getDocDir: () => (filePath === null ? null : dirOf(filePath)),
    ensureSaved: async () => {
      const save = await ask(t('imgSaveQuestion'), { title: t('imgSaveTitle'), kind: 'info' });
      if (!save) return false;
      await saveFile(true);
      return filePath !== null;
    },
  });

  menuBar.mount(els.menubar, buildMenuSections());
  // #28: the stock Milkdown keymap binds Ctrl+Shift+B / Ctrl+Alt+8 / 7 to
  // plain wrap commands (quote-in-quote, list no-op on repeat), and Ctrl+0
  // to a plain "turn into text" that ignores quote/list nesting. Capture-
  // phase interception runs before prosemirror's keymap and routes the four
  // combos through the same toggle-aware commands the menu uses.
  window.addEventListener(
    'keydown',
    (e) => {
      if (mode !== 'visual' || activeModalOverlay() !== null || findBar.hasFocus()) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const { code, shiftKey, altKey } = e;
      let block: BlockId | null = null;
      if (code === 'KeyB' && shiftKey && !altKey) block = 'quote';
      else if (code === 'Digit8' && altKey && !shiftKey) block = 'ul';
      else if (code === 'Digit7' && altKey && !shiftKey) block = 'ol';
      else if (code === 'Digit0' && !shiftKey && !altKey) block = 'text';
      if (!block) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      editBlock(block);
    },
    true,
  );
  // #91: the outline is a column of the page grid — its host is the grid
  // (#editor-panes), where it lands after the text column
  toc.mount(els.editorPanes, {
    // reading shares the visual render; split keeps its own branch — the
    // #91 gate made the split outline code-first (ATX scan + caret)
    getMode: () => (mode === 'reading' ? 'visual' : mode),
    getVisualPane: () => els.visualPane,
    getSource: () => source,
  });
  onFeaturesChanged(() => applyTocFeature());
  applyTocFeature();
  // #11 этап 1: the open files column mounts into the workspace, LEFT of
  // the strip+editor stack (владелец 2026-10-30: сайдбар не под табами —
  // его тумблер сдвигает полосу и редактор целиком); a window with a
  // single document shows no column (#109, unchanged)
  openFiles.mount(els.workspace, {
    onActivate: (id) => activateTab(id),
    onClose: (id) => void closeTab(id),
    // #145: ПКМ по строке файла — сохранить/обновить идут через активную
    // вкладку (модалы и диалоги документоцентричны)
    onSave: (id) => void saveTabById(id),
    onReload: (id) => void reloadTab(id),
    // #145: ПКМ по пустой области
    onEmptyOpen: () => void openFile(),
    onEmptyNew: () => void newFile(),
    onEmptyCloseAll: () => void closeAllTabs(),
  });
  // #11 этап 2 (владелец 2026-10-30, ДОПОЛНЕНИЕ к колонке): полоса
  // вкладок — второй ряд под тулбаром; boot-документ становится вкладкой
  // #1, полоса скрыта только пока в окне нет ни одного настоящего
  // документа (#157)
  tabStrip.mount(els.tabStrip, {
    onActivate: (id) => activateTab(id),
    onClose: (id) => void closeTab(id),
    // #145: ПКМ по табу — сохранить/обновить идут через активную вкладку
    // (модалы и диалоги документоцентричны)
    onSave: (id) => void saveTabById(id),
    onReload: (id) => void reloadTab(id),
    // #145: ПКМ по пустой области полосы
    onOpen: () => void openFile(),
    onNew: () => void newFile(),
    onCloseAll: () => void closeAllTabs(),
    // перетаскивание вкладок (владелец 2026-10-30)
    onReorder: (ids) => reorderTabs(ids),
  });
  activeTabId = nextTabId++;
  tabMru = [activeTabId];
  // active-heading tracking rides the panes' scroll (capture catches the
  // inner scrollers — crepe's wrapper, .cm-scroller)
  els.visualPane.addEventListener('scroll', queueTocActive, true);
  els.sourcePane.addEventListener('scroll', queueTocActive, true);
  // #62: the split panes scroll as one (capture — see handleSplitScrollEvent)
  els.visualPane.addEventListener(
    'scroll',
    (e) => handleSplitScrollEvent(e.target as Element),
    { capture: true, passive: true },
  );
  els.sourcePane.addEventListener(
    'scroll',
    (e) => handleSplitScrollEvent(e.target as Element),
    { capture: true, passive: true },
  );
  // rc.7 (sync audit): heights change without any scroll event on resize —
  // re-anchor the preview to where the code stands once layout settles
  // (debounced: a drag queues dozens of events)
  let resizeSyncTimer = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeSyncTimer);
    resizeSyncTimer = window.setTimeout(() => {
      toc.remeasure();
      if (mode === 'split') syncSplitScroll('code');
    }, 150);
  });
  // rc.7 (sync audit): a late-loading image grows the preview mid-read —
  // the code pane never hears about it, the pair would drift silently
  els.visualPane.addEventListener(
    'load',
    (e) => {
      if (mode === 'split' && e.target instanceof HTMLImageElement) {
        window.setTimeout(() => syncSplitScroll('code'), 60);
      }
    },
    true,
  );

  applyStaticTexts();
  // #96: the start screen grows inside the empty-state hint — same frame,
  // no extra paint on the start path (#34)
  startScreen.mount(els.emptyHint, {
    onNew: () => void newFile(),
    onOpen: () => void openFile(),
    onOpenRecent: (path) => void openPathBestWindow(path),
  });
  await visual.create(
    els.visualPane,
    '',
    () => {
      scheduleToc();
      findBar.notifyDocChanged();
      // #182: the event alone proves nothing — it also fires for the
      // programmatic replace of a load/tab return and for pane syncs. Only
      // content that actually differs from the clean reference is an edit;
      // the former userInteracted guard burned the phantom dot on every
      // deferred notification once any click had happened anywhere.
      if (currentFullText() !== baseline) {
        markDirty();
        return;
      }
      // content matches the reference: not dirty, but the stats and the
      // empty-state hint must still track the actual content
      scheduleStats();
      // #199: the deferred check is armed by markDirty() alone, so a full
      // undo back to the reference (an edit, then its reversal) left the dot
      // burning — the reversal arrives here, arm the check on this side too
      scheduleDirtyCheck();
    },
    // the right-click panel's clipboard row shares the Edit-menu commands
    {
      copy: () => void editCopy(),
      cut: () => void editCut(),
      paste: () => void editPaste(),
    },
    // #49: a whole-document paste into the empty visual editor hands its
    // front-matter block to the file-level bookkeeping (and the service
    // record above the document). R1: the sink REFUSES when a block
    // already exists — a paste must never silently replace it (the block
    // lives outside ProseMirror's undo history); the editor then runs the
    // stock paste path instead. #83: a blank-lined block adopts the
    // unparsed-prefix slot instead — same refusal rule.
    (fm, prefix) => {
      if (frontMatter !== null || unparsedPrefix !== null) return false;
      frontMatter = fm;
      unparsedPrefix = prefix;
      refreshFrontMatterView();
      return true;
    },
  );
  setMode('visual');

  els.btnReading.addEventListener('click', () => setMode('reading'));
  // #110 (Б2): every cell is always live — a submode click from Просмотр
  // starts editing that way directly
  els.btnVisual.addEventListener('click', () => setMode('visual'));
  els.btnSource.addEventListener('click', () => setMode('source'));
  els.btnSplit.addEventListener('click', () => setMode('split'));
  // #88: the Settings dialog flips the language via setLanguage; the whole
  // live-switch machinery lives here, registered once (it used to be the
  // #btn-lang click handler)
  onLangChanged(() => {
    applyStaticTexts();
    refreshChrome();
    // the native macOS menu re-localizes from the resolved language (#104);
    // a no-op command wherever there is no native menu
    if (inTauri) void invoke('set_menu_language', { lang: getLang() }).catch(() => {});
    // Crepe bakes its feature strings in at construction — rebuild the
    // visual editor so its menus/tooltips follow the new language (undo
    // history resets; a rare action, accepted). Works in source mode too:
    // the hidden editor rebuilds with the current content (front-matter
    // carved back out — Crepe must not see it, #33; the #83 prefix is
    // carved out by the same split)
    // #110 review MAJOR: while the source editor owns the content (Код /
    // Сплит), the raw text there already carries the front-matter block —
    // re-carving the COMPOSED text would adopt a prefix on top of raw
    // bytes and duplicate them in currentFullText. Split the raw text
    // instead and leave the file-level prefix exactly as it was; it is
    // recomputed on the way out of the source-owned modes.
    const rawText = contentOf(mode) === 'source' && source !== null ? source.getContent() : null;
    const carved =
      rawText !== null ? splitFrontMatter(rawText) : splitFrontMatter(currentFullText());
    frontMatter = carved.frontMatter;
    if (rawText === null) unparsedPrefix = carved.unparsedPrefix;
    suppressChange = true;
    visualRebuilding = true;
    void visual
      .rebuild(carved.body)
      .then(() => {
        // the rebuilt editor holds carved.body — sync the switch memo (#154)
        visualBodySynced = carved.body;
        // rebuild wipes the pane (visual.rebuild replaceChildren) — bring the
        // front-matter record back above the fresh editor
        refreshFrontMatterView();
        // #32: the rebuild destroyed the search decorations — re-apply
        findBar.reattach();
        // with a modal open (settings dialog) the focus must stay inside it,
        // otherwise typing goes "blind" into the document under the overlay
        const openOverlay = activeModalOverlay();
        if (openOverlay) openOverlay.querySelector<HTMLElement>('.modal')?.focus();
        else if (mode !== 'reading') focusActiveEditor();
      })
      .catch((err: unknown) => console.error('visual.rebuild failed:', err))
      .finally(() => {
        visualRebuilding = false;
        // reset in every branch — a stuck flag would freeze dirty tracking
        window.setTimeout(() => {
          suppressChange = false;
        }, 0);
      });
  });
  // #174: the toolbar theme switch — same rule as the Settings segments:
  // the wipe (#106, owner gate 2026-10-15) grows from the pressed cell
  const themeCell = (btn: HTMLButtonElement): void => {
    const m = btn === els.btnThemeLight ? 'light' : btn === els.btnThemeDark ? 'dark' : 'system';
    const r = btn.getBoundingClientRect();
    setThemeMode(m, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
    syncThemeSegments();
  };
  els.btnThemeLight.addEventListener('click', () => themeCell(els.btnThemeLight));
  els.btnThemeDark.addEventListener('click', () => themeCell(els.btnThemeDark));
  els.btnThemeSystem.addEventListener('click', () => themeCell(els.btnThemeSystem));
  // #86: real Ctrl+V pastes in either editor — the capture-phase event
  // fires before the editor consumes it, so the pristine-untitled gate
  // still sees the pre-paste (empty) document
  window.addEventListener(
    'paste',
    () => {
      if (filePath === null && !dirty && currentFullText().trim() === '') schedulePasteAnchor();
    },
    true,
  );
  // #161: the first content must hide the start screen in the same frame
  // it appears. The markdownUpdated chain can land ~200ms later and the
  // debounced stats refresh is 250ms away — meanwhile the pasted text
  // flashes over the hint and the recents. DOM 'input' events don't fire
  // for ProseMirror/CM edits (they prevent the default and write the DOM
  // themselves), so watch the DOM: a MutationObserver callback runs as a
  // microtask BEFORE the next paint. The empty-class guard makes it a
  // cheap no-op once any content is in; every entry path (typing, paste,
  // drop) in both editors is covered
  new MutationObserver(() => {
    if (!els.app.classList.contains('empty')) return;
    if (currentFullText().trim() !== '') refreshEmptyState();
  }).observe(els.app, { childList: true, subtree: true, characterData: true });

  // #170: in the WebView shell F5/Ctrl+R/Cmd+R are the engine's "reload
  // page" accelerators. A reload restarts the whole frontend and the open
  // tab list does not survive it (only the active file is restored), so
  // unsaved edits in background tabs are lost silently — no beforeunload,
  // no drafts. Block the reload accelerators in the capture phase, before
  // editors and menus see them (Chromium cancels the reload when the F5
  // keydown default is prevented). Alt stays out of the R check: AltGr is
  // Ctrl+Alt on Windows and must keep typing characters.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.code === 'F5' || (e.code === 'KeyR' && (e.ctrlKey || e.metaKey) && !e.altKey)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );

  window.addEventListener('keydown', (e) => {
    // Alt+F/E/P/O/V/H open the menu sections (physical key — the RU layout
    // reports Cyrillic in e.key); suppressed while a modal dialog is up
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && activeModalOverlay() === null) {
      // #110 (Б2 gate): Alt+1..4 — direct mode stops in cell order
      // (reading / visual / source / split); no Ctrl so AltGr layouts
      // (Ctrl+Alt on Windows) never trigger it
      const altMode = /^Digit([1-4])$/.exec(e.code);
      if (altMode) {
        e.preventDefault();
        setMode((['reading', 'visual', 'source', 'split'] as const)[Number(altMode[1]) - 1]);
        return;
      }
      if (menuBar.openByAltKey(e.code)) {
        e.preventDefault();
        return;
      }
    }
    // F1 opens the shortcuts list (#23) — a physical key, so the RU layout
    // can't break it (the Ctrl+? idea from the request needs Shift+7 on RU);
    // suppressed while a modal is up: showModal does not stack dialogs
    if (e.key === 'F1' && activeModalOverlay() === null) {
      e.preventDefault();
      openHotkeys();
      return;
    }
    // #11 (канон #109 §11.6): Ctrl+Tab — MRU-переключение вкладок,
    // Ctrl+PgDn/PgUp — соседняя. Alt+цифра не занимается: Alt+1..4 уже
    // режимные стопы (#110); MRU-оверлей — кандидат v2, MVP переключает сразу
    if (e.ctrlKey && !e.altKey && !e.metaKey && !findBar.hasFocus()) {
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        cycleTabs();
        return;
      }
      if ((e.code === 'PageDown' || e.code === 'PageUp') && !e.shiftKey) {
        const delta = e.code === 'PageDown' ? 1 : -1;
        // #157: hidden empty drafts never take the switch (cycleTabs
        // likewise) — the neighbour runs over the listed documents only
        const listed = docTabs.filter(tabListed);
        const idx = listed.findIndex((tb) => tb.id === activeTabId);
        if (idx !== -1 && listed.length > 1) {
          e.preventDefault();
          activateTab(listed[(idx + delta + listed.length) % listed.length].id);
          return;
        }
      }
    }
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) {
      // (owner audit 2026-10-15: the outline never overlays the text any
      // more — it is a column, not a dismissable surface, so Esc no longer
      // closes it; Ctrl+Shift+1 / the toolbar toggle do)
      const overlay = activeModalOverlay();
      if (overlay === null) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        // #143: the unsaved-changes ask must settle (its awaiter decides
        // what stays open), not just hide
        if (overlay === els.closeOverlay) settleCloseAsk(false);
        else hideModal(overlay);
      } else if (e.key === 'Tab') {
        trapTabKey(overlay, e);
      } else if (e.key.startsWith('Arrow') && !e.shiftKey && !e.altKey) {
        moveModalFocus(overlay, e);
      }
      return;
    }
    // match the physical key (e.code), not e.key: on the RU layout the
    // same physical O reports key='щ', so a literal 'o' check would make
    // Ctrl+O layout-dependent. Note this binds by scancode position — a
    // software-remapped layout (Dvorak etc.) gets the physical key, an
    // accepted trade-off
    const code = e.code;
    // editor-touching aliases are dead while a modal dialog is up, or while
    // the caret sits in the find bar's inputs (a non-modal surface — the
    // hotkeys must not fire into the document underneath it)
    const modalOpen = activeModalOverlay() !== null || findBar.hasFocus();
    if (code === 'KeyS') {
      e.preventDefault();
      void saveFile(e.shiftKey);
    } else if (code === 'KeyO') {
      e.preventDefault();
      void openFile();
    } else if (code === 'KeyP' && !e.altKey && (!e.shiftKey || printIsWindowsPipeline())) {
      // #135 (owner 2026-10-16): Ctrl+P opens the real print dialog,
      // Ctrl+Shift+P saves a silent PDF — the Shift combo exists only
      // where the «Сохранить в PDF…» menu item does (Windows). Both work
      // in every mode and over any dialog (the print copy re-renders from
      // the source, it never reads the live screen)
      e.preventDefault();
      if (e.shiftKey) savePdfCurrentDocument();
      else printSheetCurrentDocument();
    } else if (code === 'Slash') {
      e.preventDefault();
      toggleMode();
    } else if (!e.altKey && (code === 'Equal' || code === 'NumpadAdd')) {
      // #25: zoom ladder — works everywhere, dialogs included; AltGr
      // (Ctrl+Alt on Windows) must not zoom while typing
      e.preventDefault();
      zoomIn();
    } else if (!e.altKey && (code === 'Minus' || code === 'NumpadSubtract')) {
      e.preventDefault();
      zoomOut();
    } else if (!e.altKey && !e.shiftKey && code === 'Numpad0') {
      // reset is Ctrl+Num0: Ctrl+0 stays the "plain text" block command
      e.preventDefault();
      zoomReset();
    } else if (code === 'KeyN' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      void newFile();
    } else if (code === 'Digit1' && e.shiftKey && !e.altKey) {
      e.preventDefault();
      toggleToc();
    } else if (code === 'Digit2' && e.shiftKey && !e.altKey) {
      // #144: the open-files column rides next to the outline toggle
      e.preventDefault();
      openFiles.toggle();
      refreshOpenFiles();
    } else if (modalOpen === false && code === 'Comma' && !e.shiftKey && !e.altKey) {
      // Ctrl+, opens Settings (#87) — the VS Code convention; the combo is
      // free (no editor keymap or browser shortcut claims it, unlike the
      // taken Ctrl+/)
      e.preventDefault();
      openSettings();
    } else if (modalOpen === false && code === 'KeyW' && !e.shiftKey && !e.altKey) {
      // Ctrl+W goes through the OS close path — the unsaved-changes guard
      // (onCloseRequested) intercepts it exactly like the × button
      e.preventDefault();
      void currentWindow?.close().catch(() => {});
    } else if (modalOpen === false && code === 'KeyD' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      editDeleteLine();
    } else if (modalOpen === false && code === 'KeyL' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      editToggleTask();
    } else if (modalOpen === false && code === 'KeyN' && e.shiftKey && !e.altKey) {
      e.preventDefault();
      editClearFormatting();
    } else if (modalOpen === false && code === 'KeyX' && e.shiftKey && !e.altKey) {
      e.preventDefault();
      editMark('strike');
    } else if (modalOpen === false && code === 'KeyM' && e.shiftKey && !e.altKey) {
      e.preventDefault();
      editMark('code');
    } else if (modalOpen === false && code === 'KeyL' && e.shiftKey && !e.altKey) {
      e.preventDefault();
      editBlock('ul');
    } else if (modalOpen === false && code === 'KeyQ' && e.shiftKey && !e.altKey) {
      e.preventDefault();
      editBlock('quote');
    } else if (modalOpen === false && code === 'Period' && e.shiftKey && !e.altKey) {
      e.preventDefault();
      editBlock('quote');
    } else if (modalOpen === false && mode === 'reading' && code === 'KeyA' && !e.shiftKey && !e.altKey) {
      // #66: the read-only view gets no keymap from ProseMirror — the
      // native Ctrl+A would select the whole window chrome; select the
      // document instead (Ctrl+C then copies it as markdown, #47)
      e.preventDefault();
      editSelectAll();
    } else if (
      modalOpen === false &&
      contentOf(mode) === 'source' &&
      // #62 review: in split the block hotkeys belong to the code pane —
      // a preview-focused (readonly) selection must not be edited blind;
      // in plain «Код» the old focus-independent behavior stays
      (mode === 'source' || document.activeElement?.closest('#source-editor') !== null) &&
      sourceHotkey(code, e.shiftKey, e.altKey)
    ) {
      e.preventDefault();
    }
  });

  // #66/#62: links are live in the reading mode and the split preview
  // (Obsidian) — a plain click on an external link opens it in the system
  // browser; without this the non-editable view would let the WebView
  // itself navigate away from the document. Internal `#` anchors are
  // visual.ts's business (#59).
  els.visualPane.addEventListener(
    'click',
    (e) => {
      if (mode !== 'reading' && mode !== 'split') return;
      const a = (e.target as Element | null)?.closest?.('.ProseMirror a[href]') as HTMLAnchorElement | null;
      if (!a || a.getAttribute('href')?.startsWith('#')) return;
      e.preventDefault();
      if (/^(https?|mailto):$/.test(a.protocol)) openExternal(a.href);
    },
    true,
  );

  // files dragged from the OS: plain HTML5 drop (Tauri's native drag-drop
  // handler is off — see openDroppedFiles)
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    const dt = e.dataTransfer;
    const files = Array.from(dt?.files ?? []);
    if (!dt || files.length === 0) return;
    e.preventDefault();
    // #146: every dropped markdown file opens (its own tab when several)
    const mdFiles = files.filter((f) => MD_PATH_RE.test(f.name));
    if (mdFiles.length > 0) void openDroppedFiles(dt, mdFiles);
    // #68: the rest — an image dropped into the visual editor is inserted
    // by the upload plugin (saved to assets/ next to the document); the
    // not-a-markdown nag stays for drops elsewhere (chrome, source mode)
    if (files.length > mdFiles.length) {
      const intoVisualEditor =
        mode === 'visual' &&
        e.target instanceof Element &&
        e.target.closest('#visual-editor') !== null;
      if (!intoVisualEditor) {
        void message(t('notMarkdown'), { title: 'ProsaMD', kind: 'info' });
      }
    }
  });

  refreshChrome();
  reportDocState();

  // About dialog: the version in the statusbar opens it; the update check
  // that used to live there moved into the dialog
  els.stVersion.addEventListener('click', () => openAbout());
  // #91: toolbar outline toggle — same code path as View → Outline
  els.btnToc.addEventListener('click', () => toggleToc());
  // #144: the open-files column toggle (the state itself lives in the
  // panel's persisted preference; refreshOpenFiles syncs aria-pressed)
  els.btnOpenFiles.addEventListener('click', () => {
    openFiles.toggle();
    refreshOpenFiles();
  });
  // #23: statusbar entry point for the shortcuts list
  els.stHotkeys.addEventListener('click', () => openHotkeys());
  // #125: clicking the file path copies the full path — the minimal
  // feedback is the tooltip saying so for a moment (an untitled file never
  // carries the click affordance, see refreshChrome)
  let pathCopiedTimer = 0;
  const copyPathOnce = async (): Promise<void> => {
    if (filePath === null) return;
    if (await writeClipboard(filePath)) {
      els.stPath.title = t('pathCopied');
      window.clearTimeout(pathCopiedTimer);
      pathCopiedTimer = window.setTimeout(() => {
        els.stPath.title = filePath ?? '';
      }, 1500);
    }
  };
  els.stPath.addEventListener('click', () => void copyPathOnce());
  els.stPath.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    void copyPathOnce();
  });
  els.aboutClose.addEventListener('click', () => hideModal(els.aboutOverlay));
  els.aboutCheck.addEventListener('click', () => {
    hideModal(els.aboutOverlay);
    void checkForUpdates(true);
  });
  els.aboutOverlay.addEventListener('click', (e) => {
    if (e.target === els.aboutOverlay) hideModal(els.aboutOverlay);
  });

  // hotkeys dialog shares the modal mechanics (Escape/Tab trap come from
  // the central keydown handler via activeModalOverlay)
  els.hotkeysClose.addEventListener('click', () => hideModal(els.hotkeysOverlay));
  els.hotkeysOverlay.addEventListener('click', (e) => {
    if (e.target === els.hotkeysOverlay) hideModal(els.hotkeysOverlay);
  });
  // #42: focus lands on the dialog card, and the scrollable list is a
  // descendant, not the ancestor — arrows would do nothing there. While
  // the CARD holds focus, Up/Down scroll the list (a third of its visible
  // height per press) and stop — moveModalFocus would otherwise pull the
  // focus off the card to the first button. On the × / online-link the
  // Windows-style arrow focus cycling stays as is
  els.hotkeysModal.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (e.target !== els.hotkeysModal) return;
    e.preventDefault();
    e.stopPropagation();
    const step = Math.round(els.hotkeysBody.clientHeight / 3);
    els.hotkeysBody.scrollTop += e.key === 'ArrowDown' ? step : -step;
  });
  // settings dialog: same modal mechanics; the language buttons apply the
  // switch live — setLanguage runs the onLangChanged machinery above, and
  // applyStaticTexts re-labels the dialog (and its pressed mark) on the way
  els.settingsClose.addEventListener('click', () => hideModal(els.settingsOverlay));
  els.settingsOverlay.addEventListener('click', (e) => {
    if (e.target === els.settingsOverlay) hideModal(els.settingsOverlay);
  });
  // what's new dialog: same modal mechanics; the changelog link opens in
  // the system browser (the WebView must not navigate away, #66 pattern)
  els.whatsnewClose.addEventListener('click', () => hideModal(els.whatsnewOverlay));
  els.whatsnewOverlay.addEventListener('click', (e) => {
    if (e.target === els.whatsnewOverlay) hideModal(els.whatsnewOverlay);
  });
  els.whatsnewLink.addEventListener('click', (e) => {
    e.preventDefault();
    openExternal(els.whatsnewLink.href);
  });
  els.settingsLangRu.addEventListener('click', () => setLanguage('ru'));
  els.settingsLangEn.addEventListener('click', () => setLanguage('en'));
  els.settingsLangZh.addEventListener('click', () => setLanguage('zh'));
  // #172: the theme segmented control — the wipe (#106) grows from the
  // pressed segment, same rule as the toolbar button
  const themeSegOrigin = (btn: HTMLElement): ThemeOrigin => {
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  els.settingsThemeLight.addEventListener('click', () => {
    setThemeMode('light', themeSegOrigin(els.settingsThemeLight));
    syncThemeSegments();
  });
  els.settingsThemeDark.addEventListener('click', () => {
    setThemeMode('dark', themeSegOrigin(els.settingsThemeDark));
    syncThemeSegments();
  });
  els.settingsThemeSystem.addEventListener('click', () => {
    setThemeMode('system', themeSegOrigin(els.settingsThemeSystem));
    syncThemeSegments();
  });
  // #178: the opening mode is a stored preference only — it applies to the
  // NEXT file that lands; the current document keeps its mode
  els.settingsModeReading.addEventListener('click', () => {
    setOpeningMode('reading');
    syncModeSegments();
  });
  els.settingsModeVisual.addEventListener('click', () => {
    setOpeningMode('visual');
    syncModeSegments();
  });
  els.settingsModeSource.addEventListener('click', () => {
    setOpeningMode('source');
    syncModeSegments();
  });
  els.settingsModeSplit.addEventListener('click', () => {
    setOpeningMode('split');
    syncModeSegments();
  });
  // #160: the toggle writes through immediately; applyStaticTexts re-syncs
  // the mark from storage on the way (e.g. after a live language switch)
  els.settingsUpdatesAuto.addEventListener('change', () => {
    setAutoUpdateEnabled(els.settingsUpdatesAuto.checked);
  });
  // #104: native macOS menu — report the resolved language once at boot
  // (the bar starts Russian) and receive its "Settings…" item back. The
  // listener must sit on THIS window (a global listen() matches in every
  // webview, so the focused-window routing from menu.rs would leak into
  // all of them — review MAJOR-1)
  if (inTauri) {
    void invoke('set_menu_language', { lang: getLang() }).catch(() => {});
    void currentWindow?.listen<string>('prosa://menu', (e) => {
      // same modal gate as the Ctrl+, handler — no stacking over Help/About
      if (e.payload === 'settings' && activeModalOverlay() === null) openSettings();
    });
  }
  for (const link of els.aboutLinks) {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      if (inTauri) {
        void openUrl(link.href).catch((err) => {
          void message(String(err), { title: 'ProsaMD', kind: 'error' });
        });
      } else {
        window.open(link.href, '_blank', 'noreferrer');
      }
    });
  }

  // close confirmation — #143: the shared unsaved-changes modal (a dirty
  // tab's × or «Обновить», and the window close — plural wording and
  // «Сохранить все» when several tabs are dirty)
  els.ccCancel.addEventListener('click', () => settleCloseAsk(false));
  els.closeOverlay.addEventListener('click', (e) => {
    if (e.target === els.closeOverlay) settleCloseAsk(false);
  });
  els.ccDontSave.addEventListener('click', () => void answerCloseAsk(false));
  els.ccSave.addEventListener('click', () => void answerCloseAsk(true));
  void currentWindow?.onCloseRequested(async (event) => {
    if (forceClose) return;
    // #143: every dirty tab guards the window, and all of them are asked
    // about in one modal (the old flow named and saved only the active
    // document, silently dropping the background tabs)
    syncActiveIntoTabs();
    const dirtyTabs = docTabs.filter((tb) => tb.unsaved);
    if (dirtyTabs.length === 0) return;
    event.preventDefault();
    const first = dirtyTabs[0];
    await askUnsaved(
      { kind: 'window' },
      first.id === activeTabId ? fileName() : tabName(first),
      dirtyTabs.length,
    );
  });

  if (inTauri) {
    // document windows created by the Rust side carry their file in the URL
    const qsFile = new URLSearchParams(location.search).get('file');
    let opened = false;
    if (qsFile !== null && MD_PATH_RE.test(qsFile)) {
      opened = await loadPath(qsFile, { opening: true });
    }
    // cold start on the main window: the OS passed the associated file(s)
    // as CLI arguments (#146: a multi-select open passes several — the
    // first takes the pristine window, the rest become its tabs)
    if (!opened && currentWindow?.label === 'main') {
      try {
        const initial = await invoke<string[]>('get_initial_files');
        for (const path of initial) {
          if (!MD_PATH_RE.test(path)) continue;
          if (!opened) opened = await loadPath(path, { opening: true });
          else await openAsTab(path);
        }
      } catch {
        // command unavailable — nothing to open
      }
    }

    // #114: if the Rust watchdog recreated this window over a dead
    // UI↔WebContent channel, its document arrives as a recovery draft —
    // fresher than the file just loaded from disk, or the whole document
    // for an untitled one
    if (isMac) {
      try {
        const rec = await invoke<{ path: string | null; content: string | null } | null>(
          'pop_recovery',
        );
        if (rec && typeof rec.content === 'string') {
          // BLOCK-2: the draft must stay unsaved work over the disk bytes
          // — applyRecovered keeps the clean anchors with the file, so a
          // full undo back to the draft cannot silently clear the unsaved
          // flag and lose it on close
          applyRecovered(rec.content, typeof rec.path === 'string' ? rec.path : null);
        }
      } catch {
        // command unavailable — a normal window, nothing to recover
      }
    }

    // #34: the primary content has landed and will paint in this frame —
    // reveal the window now (it starts hidden, see tauri.conf.json/lib.rs,
    // so the white WebView2 flash and the empty-shell frame never show).
    // The Rust fallback timer shows it even if this script never runs.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        void currentWindow
          ?.show()
          .then(() => {
            // #71: a window shown from hidden does not reliably hand
            // keyboard focus to the WebView2 — the caret sat in a focused
            // element no keystroke could reach until the user clicked.
            // setFocus claims the OS-level focus (warn on rejection like
            // setTitle, #43 — the capability may be missing), then the
            // editor is re-focused now that the view is visible.
            void currentWindow?.setFocus().catch((err) => console.warn('setFocus failed:', err));
            focusActiveEditor();
          })
          .catch(() => {});
      }),
    );

    // version shown in the statusbar opens the About dialog
    void getVersion()
      .then((v) => {
        appVersion = v;
        els.stVersion.textContent = `v${v}`;
        els.stVersion.hidden = false;
        refreshAboutVersion();
        // #37: an updated app lights the «What's new» dot on Справка until
        // the summary is opened; a fresh install records the version silently
        checkWhatsNew(v, (pending) => {
          if (pending) menuBar.setBadge('KeyH', true);
        });
        // every document window runs the same check — when another window
        // views the summary first, its storage write must put this dot out
        // too (the storage event only fires in the OTHER same-origin windows)
        window.addEventListener('storage', (e) => {
          if (e.key === 'prosa.whats-new' && e.newValue !== null && e.newValue === appVersion) {
            menuBar.setBadge('KeyH', false);
          }
        });
      })
      .catch(() => {});
    // background update check shortly after launch; only the main window runs
    // it so multiple documents don't race to install the same update. #160:
    // with the automatic check off this never runs — no update network at
    // startup; the manual check in About stays available
    if (currentWindow?.label === 'main' && autoUpdateEnabled()) {
      window.setTimeout(() => void checkForUpdates(false), 3000);
    }
  }

  // #157: an empty boot never runs applyLoaded — draw the strip once here
  // (it stays hidden: an auto placeholder is not a listed document)
  refreshOpenFiles();

  // #34: the initial file (if any) has been applied — the honest empty
  // state may replace the pending loader
  delete els.app.dataset.pending;
}

// The Rust side routes a file opened outside any window (a second
// instance) here. The file lands in THIS window — dedup activation, a
// pristine untitled slot replacement, or a new tab (#11 canon, #149: a
// window never spawns another window for a file).
function prosaOpen(path: string): void {
  if (!MD_PATH_RE.test(path)) return;
  void openAsTab(path);
}
(window as unknown as { __prosaOpen?: (path: string) => void }).__prosaOpen = prosaOpen;

// #114: macOS can sever the UI↔WebContent channel at random (the WebKit
// 274818 family) — the Rust watchdog watches these pings and recreates the
// webview when they stop. Runs at module load, before init()'s slow work:
// the watchdog judges silence from the window's birth, so the first ping
// goes out immediately — a long synchronous init must not read as the
// never-booted white window. A dirty document rides along with the ping,
// so a recovery loses at most one interval of typing.
const utf8Len = (text: string): number => new TextEncoder().encode(text).length;
if (inTauri && isMac) {
  const ping = (): void => {
    // every pong carries the page's own visibility: a page the system
    // suspended (display sleep, occlusion, another Space) cannot ping on
    // schedule and must not be judged dead while its window keeps focus
    // (review MAJOR-в)
    void invoke('watchdog_pong', {
      visible: document.visibilityState === 'visible',
    }).catch(() => {});
  };
  ping();
  // resume announces itself — the visibilitychange fires the moment the
  // system un-suspends the page, before any throttled timer would
  document.addEventListener('visibilitychange', ping);
  window.setInterval(() => {
    ping();
    if (unsavedContent()) {
      const text = currentFullText();
      // mirrors the Rust-side MAX_DRAFT_BYTES, measured in UTF-8 bytes:
      // text.length counts UTF-16 code units and halves the budget for
      // Cyrillic text (review MAJOR-б)
      if (utf8Len(text) <= 1_000_000) {
        void invoke('watchdog_draft', { content: text }).catch(() => {});
      }
    }
  }, 2000);
}

void init();
