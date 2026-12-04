import { storageGet, storageSet } from './storage';

export type Lang = 'ru' | 'en' | 'zh';

const STORAGE_KEY = 'prosa.lang';

const strings = {
  ru: {
    open: 'Открыть…',
    save: 'Сохранить',
    saveAs: 'Сохранить как…',
    reading: 'Просмотр',
    visual: 'Визуальный редактор',
    source: 'Код',
    split: 'Сплит',
    untitled: 'Без названия',
    unsaved: 'Несохранённые изменения',
    words: 'слов',
    word: 'слово',
    chars: 'симв.',
    openError: 'Не удалось открыть файл',
    saveError: 'Не удалось сохранить файл',
    notMarkdown: 'Это не Markdown-файл',
    toolbar: 'Панель инструментов',
    minShort: 'мин',
    emptyDrop: 'Начните писать или вставьте текст — это станет новым документом',
    // #131-4: Просмотр cannot write — its own empty-document line
    emptyDropReading: 'Пустой документ — создайте новый или откройте файл',
    ehPaste: 'вставить',
    ehMode: 'режим',
    ehSettings: 'настройки',
    ehAllKeys: 'все сочетания клавиш',
    formatKbd: 'ПКМ',
    formatMouse: 'Правая кнопка мыши',
    formatPanel: 'форматирование',
    modeToggle: 'Режим',
    // #110: the View-menu entry for the Просмотр ↔ Редактирование switch
    modeViewToggle: 'Просмотр / редактирование',
    versionTip: 'О программе',
    aboutDesc: 'Минималистичный открытый редактор и просмотрщик Markdown — «блокнот» для .md-файлов',
    versionWord: 'Версия',
    licenseLink: 'Лицензия MIT',
    checkUpdates: 'Проверить обновления',
    closeTip: 'Закрыть',
    closeQuestion: 'В документе «{name}» есть несохранённые изменения.',
    // #143: the window close with several dirty tabs at once
    closeQuestionMany: 'В {n} документах есть несохранённые изменения.',
    saveAll: 'Сохранить все',
    dontSave: 'Не сохранять',
    // #145: the open-files list's context menus
    reload: 'Обновить',
    closeAll: 'Закрыть все',
    cancel: 'Отмена',
    upToDate: 'У вас последняя версия ProsaMD',
    updateTitle: 'Обновление ProsaMD',
    updateAvailable: 'Доступна версия {version}. Установить сейчас?',
    updateSaveFirst:
      'Для установки приложение перезапустится, несохранённый документ будет потерян. Сохранить его перед обновлением?',
    updateDownloading: 'Скачивание обновления…',
    updateInstalling: 'Установка обновления…',
    updateCheckError: 'Не удалось проверить обновления',
    updateError: 'Не удалось установить обновление',
    updateOtherDirty:
      'В других окнах ProsaMD есть несохранённые изменения — при установке обновления они будут потеряны. Продолжить?',
    menuBar: 'Строка меню',
    mFile: 'Файл',
    mEdit: 'Правка',
    mParagraph: 'Параграф',
    mFormat: 'Формат',
    mView: 'Вид',
    mHelp: 'Справка',
    newDoc: 'Создать',
    undo: 'Отменить',
    redo: 'Повторить',
    cut: 'Вырезать',
    copy: 'Копировать',
    copyForWord: 'Копировать для Word',
    paste: 'Вставить',
    selectAll: 'Выделить всё',
    deleteLine: 'Удалить строку',
    taskToggle: 'Флажок задачи [x]',
    clearFormat: 'Снять форматирование',
    clipboardError: 'Не удалось обратиться к буферу обмена',
    imgSaveTitle: 'Вставка картинки',
    imgSaveQuestion:
      'Чтобы вставить картинку, сначала сохраните документ — файл картинки будет лежать рядом с ним в подпапке assets/. Сохранить сейчас?',
    imgSaveError: 'Не удалось сохранить файл картинки',
    themeLight: 'Светлая',
    themeDark: 'Тёмная',
    themeSystem: 'Системная',
    tocTitle: 'Оглавление',
    tocOnPage: 'На странице',
    tocEmpty: 'Заголовков нет',
    // #11: open files column + tab strip
    openFilesTitle: 'Открытые',
    closeTab: 'Закрыть документ',
    openFilesEmpty: 'Нет открытых документов',
    // #96: start screen (empty state)
    ssNewFile: 'Новый файл',
    ssOpenFile: 'Открыть файл…',
    ssRecent: 'Недавние',
    ssDrop: 'или перетащите .md-файл в окно',
    ssRemove: 'Убрать из недавних',
    ssToday: 'сегодня',
    ssYesterday: 'вчера',
    website: 'Веб-сайт',
    sourceCode: 'Исходный код',
    // Help-menu links (гейт 2026-10-16, вариант А): the CloudTips page and
    // the site's feedback form — one external-links family with the site
    tipAuthor: 'Поблагодарить автора',
    feedback: 'Предложения и замечания',
    hotkeys: 'Горячие клавиши',
    // #107: the F1 window — shortcut list plus a link to the site docs
    help: 'Справка',
    helpOnline: 'Онлайн-справка: разметка Markdown',
    // #105: .deb installs update by installing the next package
    updateDebPackage: 'Установка из .deb обновляется новым пакетом со страницы релизов.',
    settings: 'Настройки…',
    settingsTitle: 'Настройки',
    settingsLangSection: 'Язык интерфейса',
    // #172: the theme mode segmented control in Settings
    settingsThemeSection: 'Тема оформления',
    // #178: the mode files open in (segment labels reuse the mode names)
    settingsModeSection: 'Режим при открытии файла',
    // #160: the auto-update toggle in Settings
    settingsUpdatesSection: 'Обновления',
    updatesAuto: 'Проверять обновления автоматически',
    // #32: find & replace bar + its Edit-menu entries
    findMenu: 'Найти…',
    findReplaceMenu: 'Найти и заменить…',
    findLabel: 'Найти',
    replaceLabel: 'Заменить на',
    findCountLabel: 'Совпадения',
    findNextTip: 'Следующее совпадение (Enter)',
    findPrevTip: 'Предыдущее совпадение (Shift+Enter)',
    matchCaseTip: 'Учитывать регистр',
    replaceBtn: 'Заменить',
    replaceAllBtn: 'Все',
    replaceAllTip: 'Заменить все',
    // #25: zoom (View menu)
    zoomIn: 'Увеличить',
    zoomOut: 'Уменьшить',
    zoomReset: 'Масштаб 100%',
    // #24 → #134: print/save-PDF (File menu) + the failure dialogs — the
    // wording follows the platform's actual pipeline (print.ts)
    print: 'Печать…',
    savePdf: 'Сохранить в PDF…',
    printError: 'Не удалось выполнить печать',
    printErrorPdf: 'Не удалось создать PDF',
    closeWindow: 'Закрыть окно',
    // #125: the status-bar path copy feedback
    pathCopied: 'Путь скопирован',
    // #37: what's new (Help menu + modal)
    whatsNew: 'Что нового',
    changelogFull: 'Полная история версий',
    // имена языков — эндонимы, не переводятся ни в одном из словарей
    langRu: 'Русский',
    langEn: 'English',
    langZh: '中文',
  },
  en: {
    open: 'Open…',
    save: 'Save',
    saveAs: 'Save as…',
    reading: 'Reading',
    visual: 'Visual editor',
    // "Code", not "Source code": the Help menu already links to the repo as
    // "Source code" (mirrors RU «Код» / «Исходный код», #81)
    source: 'Code',
    split: 'Split',
    untitled: 'Untitled',
    unsaved: 'Unsaved changes',
    words: 'words',
    word: 'word',
    chars: 'chars',
    openError: 'Failed to open file',
    saveError: 'Failed to save file',
    notMarkdown: 'Not a Markdown file',
    toolbar: 'Toolbar',
    minShort: 'min',
    emptyDrop: 'Start writing or paste text — it becomes a new document',
    // #131-4: reading cannot write — its own empty-document line
    emptyDropReading: 'Empty document — create a new file or open one',
    ehPaste: 'paste',
    ehMode: 'mode',
    ehSettings: 'settings',
    ehAllKeys: 'all shortcuts',
    formatKbd: 'RMB',
    formatMouse: 'Right mouse button',
    formatPanel: 'formatting',
    modeToggle: 'Mode',
    // #110: the View-menu entry for the reading ↔ editing switch
    modeViewToggle: 'Reading / editing',
    versionTip: 'About ProsaMD',
    aboutDesc: 'A minimal open-source Markdown editor & viewer — a "notepad" for .md files',
    versionWord: 'Version',
    licenseLink: 'MIT License',
    checkUpdates: 'Check for updates',
    closeTip: 'Close',
    closeQuestion: '"{name}" has unsaved changes.',
    // #143: the window close with several dirty tabs at once
    closeQuestionMany: '{n} documents have unsaved changes.',
    saveAll: 'Save all',
    dontSave: "Don't save",
    // #145: the open-files list's context menus
    reload: 'Reload',
    closeAll: 'Close all',
    cancel: 'Cancel',
    upToDate: 'ProsaMD is up to date',
    updateTitle: 'ProsaMD update',
    updateAvailable: 'Version {version} is available. Install now?',
    updateSaveFirst:
      'The app will restart to install the update and unsaved changes will be lost. Save the document first?',
    updateDownloading: 'Downloading update…',
    updateInstalling: 'Installing update…',
    updateCheckError: 'Failed to check for updates',
    updateError: 'Failed to install the update',
    updateOtherDirty:
      'Other ProsaMD windows have unsaved changes — they will be lost when the update installs. Continue?',
    menuBar: 'Menu bar',
    mFile: 'File',
    mEdit: 'Edit',
    mParagraph: 'Paragraph',
    mFormat: 'Format',
    mView: 'View',
    mHelp: 'Help',
    newDoc: 'New',
    undo: 'Undo',
    redo: 'Redo',
    cut: 'Cut',
    copy: 'Copy',
    copyForWord: 'Copy for Word',
    paste: 'Paste',
    selectAll: 'Select all',
    deleteLine: 'Delete line',
    taskToggle: 'Task checkbox [x]',
    clearFormat: 'Clear formatting',
    clipboardError: 'Clipboard access failed',
    imgSaveTitle: 'Pasting an image',
    imgSaveQuestion:
      'Save the document first — the image file will live next to it in an assets/ subfolder. Save now?',
    imgSaveError: 'Failed to save the image file',
    themeLight: 'Light',
    themeDark: 'Dark',
    themeSystem: 'System',
    tocTitle: 'Outline',
    tocOnPage: 'On this page',
    tocEmpty: 'No headings yet',
    // #11: open files column + tab strip
    openFilesTitle: 'Open files',
    closeTab: 'Close document',
    openFilesEmpty: 'No open documents',
    // #96: start screen (empty state)
    ssNewFile: 'New file',
    ssOpenFile: 'Open file…',
    ssRecent: 'Recent',
    ssDrop: 'or drop a .md file into the window',
    ssRemove: 'Remove from recent',
    ssToday: 'today',
    ssYesterday: 'yesterday',
    website: 'Website',
    sourceCode: 'Source code',
    tipAuthor: 'Support the author',
    feedback: 'Feedback',
    hotkeys: 'Keyboard shortcuts',
    // #107: the F1 window — shortcut list plus a link to the site docs
    help: 'Help',
    helpOnline: 'Online help: Markdown reference',
    // #105: .deb installs update by installing the next package
    updateDebPackage: 'The .deb install updates by installing the newer package from the releases page.',
    settings: 'Settings…',
    settingsTitle: 'Settings',
    settingsLangSection: 'Interface language',
    // #172: the theme mode segmented control in Settings
    settingsThemeSection: 'Theme',
    // #178: the mode files open in (segment labels reuse the mode names)
    settingsModeSection: 'Opening mode',
    // #160: the auto-update toggle in Settings
    settingsUpdatesSection: 'Updates',
    updatesAuto: 'Check for updates automatically',
    // #32: find & replace bar + its Edit-menu entries
    findMenu: 'Find…',
    findReplaceMenu: 'Find and replace…',
    findLabel: 'Find',
    replaceLabel: 'Replace with',
    findCountLabel: 'Matches',
    findNextTip: 'Next match (Enter)',
    findPrevTip: 'Previous match (Shift+Enter)',
    matchCaseTip: 'Match case',
    replaceBtn: 'Replace',
    replaceAllBtn: 'All',
    replaceAllTip: 'Replace all',
    // #25: zoom (View menu)
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    zoomReset: 'Actual size',
    // #24: print (File menu) + its failure dialog
    print: 'Print…',
    savePdf: 'Save as PDF…',
    printError: 'Failed to print',
    printErrorPdf: 'Failed to create the PDF',
    closeWindow: 'Close window',
    // #125: the status-bar path copy feedback
    pathCopied: 'Path copied',
    // #37: what's new (Help menu + modal)
    whatsNew: "What's new",
    changelogFull: 'Full version history',
    // language names are endonyms — identical in both dictionaries
    langRu: 'Русский',
    langEn: 'English',
    langZh: '中文',
  },
  // #168: Simplified Chinese. The style rules mirror the RU/EN ones (owner
  // copy style: one line per item, «нажатие»-calm wording) plus the usual
  // zh-CN UI conventions — 设置/保存/打开, full-width punctuation in prose,
  // the ellipsis kept where the RU/EN labels carry one.
  zh: {
    open: '打开…',
    save: '保存',
    saveAs: '另存为…',
    reading: '阅读',
    visual: '可视化编辑器',
    source: '代码',
    split: '分屏',
    untitled: '未命名',
    unsaved: '未保存的更改',
    words: '词',
    word: '词',
    chars: '字符',
    openError: '无法打开文件',
    saveError: '无法保存文件',
    notMarkdown: '这不是 Markdown 文件',
    toolbar: '工具栏',
    minShort: '分钟',
    emptyDrop: '开始输入或粘贴文本，它将成为一个新文档',
    // #131-4: reading cannot write — its own empty-document line
    emptyDropReading: '空白文档：新建一个，或打开现有文件',
    ehPaste: '粘贴',
    ehMode: '模式',
    ehSettings: '设置',
    ehAllKeys: '所有快捷键',
    formatKbd: '右键',
    formatMouse: '鼠标右键',
    formatPanel: '格式化',
    modeToggle: '模式',
    // #110: the View-menu entry for the Просмотр ↔ Редактирование switch
    modeViewToggle: '阅读 / 编辑',
    versionTip: '关于 ProsaMD',
    aboutDesc: '极简开源的 Markdown 编辑器与查看器——.md 文件的“记事本”',
    versionWord: '版本',
    licenseLink: 'MIT 许可证',
    checkUpdates: '检查更新',
    closeTip: '关闭',
    closeQuestion: '文档“{name}”有未保存的更改。',
    // #143: the window close with several dirty tabs at once
    closeQuestionMany: '{n} 个文档有未保存的更改。',
    saveAll: '全部保存',
    dontSave: '不保存',
    // #145: the open-files list's context menus
    reload: '重新加载',
    closeAll: '全部关闭',
    cancel: '取消',
    upToDate: '您已在使用最新版 ProsaMD',
    updateTitle: 'ProsaMD 更新',
    updateAvailable: '发现新版本 {version}。立即安装吗？',
    updateSaveFirst: '安装更新时应用将重新启动，未保存的文档将会丢失。要先保存吗？',
    updateDownloading: '正在下载更新…',
    updateInstalling: '正在安装更新…',
    updateCheckError: '无法检查更新',
    updateError: '无法安装更新',
    updateOtherDirty: '其他 ProsaMD 窗口有未保存的更改，安装更新后将会丢失。是否继续？',
    menuBar: '菜单栏',
    mFile: '文件',
    mEdit: '编辑',
    mParagraph: '段落',
    mFormat: '格式',
    mView: '查看',
    mHelp: '帮助',
    newDoc: '新建',
    undo: '撤销',
    redo: '重做',
    cut: '剪切',
    copy: '复制',
    copyForWord: '复制为 Word 格式',
    paste: '粘贴',
    selectAll: '全选',
    deleteLine: '删除行',
    taskToggle: '任务复选框 [x]',
    clearFormat: '清除格式',
    clipboardError: '无法访问剪贴板',
    imgSaveTitle: '插入图片',
    imgSaveQuestion: '插入图片前请先保存文档——图片文件将保存在文档旁的 assets/ 子文件夹中。现在保存吗？',
    imgSaveError: '无法保存图片文件',
    themeLight: '浅色',
    themeDark: '深色',
    themeSystem: '跟随系统',
    tocTitle: '大纲',
    tocOnPage: '本页内容',
    tocEmpty: '暂无标题',
    // #11: open files column + tab strip
    openFilesTitle: '打开的文件',
    closeTab: '关闭文档',
    openFilesEmpty: '没有打开的文档',
    // #96: start screen (empty state)
    ssNewFile: '新建文件',
    ssOpenFile: '打开文件…',
    ssRecent: '最近使用',
    ssDrop: '或将 .md 文件拖入窗口',
    ssRemove: '从最近使用中移除',
    ssToday: '今天',
    ssYesterday: '昨天',
    website: '网站',
    sourceCode: '源代码',
    // Help-menu links (гейт 2026-10-16, вариант А)
    tipAuthor: '支持作者',
    feedback: '意见反馈',
    hotkeys: '快捷键',
    // #107: the F1 window — shortcut list plus a link to the site docs
    help: '帮助',
    helpOnline: '在线帮助：Markdown 语法',
    // #105: .deb installs update by installing the next package
    updateDebPackage: '.deb 安装的更新方式是从发布页安装新版本软件包。',
    settings: '设置…',
    settingsTitle: '设置',
    settingsLangSection: '界面语言',
    // #172: the theme mode segmented control in Settings
    settingsThemeSection: '主题',
    // #178: the mode files open in (segment labels reuse the mode names)
    settingsModeSection: '文件打开模式',
    // #160: the auto-update toggle in Settings
    settingsUpdatesSection: '更新',
    updatesAuto: '自动检查更新',
    // #32: find & replace bar + its Edit-menu entries
    findMenu: '查找…',
    findReplaceMenu: '查找和替换…',
    findLabel: '查找',
    replaceLabel: '替换为',
    findCountLabel: '匹配项',
    findNextTip: '下一个匹配项（Enter）',
    findPrevTip: '上一个匹配项（Shift+Enter）',
    matchCaseTip: '区分大小写',
    replaceBtn: '替换',
    replaceAllBtn: '全部',
    replaceAllTip: '替换全部',
    // #25: zoom (View menu)
    zoomIn: '放大',
    zoomOut: '缩小',
    zoomReset: '实际大小',
    // #24 → #134: print/save-PDF (File menu) + the failure dialogs
    print: '打印…',
    savePdf: '另存为 PDF…',
    printError: '打印失败',
    printErrorPdf: '无法创建 PDF',
    closeWindow: '关闭窗口',
    // #125: the status-bar path copy feedback
    pathCopied: '路径已复制',
    // #37: what's new (Help menu + modal)
    whatsNew: '更新内容',
    changelogFull: '完整版本历史',
    // language names are endonyms — identical in both dictionaries
    langRu: 'Русский',
    langEn: 'English',
    langZh: '中文',
  },
} as const;

export type StrKey = keyof (typeof strings)['ru'];

let current: Lang = detectLang();

function detectLang(): Lang {
  const saved = storageGet(STORAGE_KEY);
  if (saved === 'ru' || saved === 'en' || saved === 'zh') return saved;
  const ui = navigator.language.toLowerCase();
  if (ui.startsWith('ru')) return 'ru';
  // zh-Hans/zh-Hant/zh-CN/… all resolve to the Simplified dictionary (#168)
  if (ui.startsWith('zh')) return 'zh';
  return 'en';
}

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  current = lang;
  storageSet(STORAGE_KEY, lang);
}

export function t(key: StrKey): string {
  return strings[current][key];
}

// ---------- CodeMirror UI phrases (#76) ----------
// CodeMirror renders its own UI (the Ctrl+F search panel, the go-to-line
// dialog on Ctrl+Alt+G, fold-gutter tooltips, screen-reader announcements)
// through view.state.phrase(), which falls back to the phrase's English
// source string — so that string is the key below. The English dictionary
// repeats CodeMirror's defaults explicitly, both languages stay symmetric
// (same pattern as crepe-locale.ts).
const cmPhrases: Record<Lang, Record<string, string>> = {
  ru: {
    // @codemirror/search — the search panel and its announcements
    Find: 'Найти',
    Replace: 'Заменить',
    next: 'Далее',
    previous: 'Назад',
    all: 'Все',
    'match case': 'Учитывать регистр',
    regexp: 'Регулярное выражение',
    'by word': 'Слово целиком',
    replace: 'Заменить',
    'replace all': 'Заменить все',
    close: 'Закрыть',
    'Go to line': 'Перейти к строке',
    go: 'Перейти',
    'current match': 'Текущее совпадение',
    'on line': 'в строке',
    'replaced $ matches': 'Заменено совпадений: $',
    'replaced match on line $': 'Заменено совпадение в строке $',
    // @codemirror/language — folding (gutter tooltips, announcements)
    'Fold line': 'Свернуть строку',
    'Unfold line': 'Развернуть строку',
    'Folded lines': 'Свёрнуты строки',
    'Unfolded lines': 'Развёрнуты строки',
    to: 'до',
    'folded code': 'Свёрнутый код',
    unfold: 'Развернуть',
    // @codemirror/view, autocomplete, commands, lint (basicSetup surface)
    'Control character': 'Управляющий символ',
    Completions: 'Автодополнение',
    'Selection deleted': 'Выделение удалено',
    Diagnostics: 'Диагностика',
    'No diagnostics': 'Нет замечаний',
  },
  en: {
    Find: 'Find',
    Replace: 'Replace',
    next: 'next',
    previous: 'previous',
    all: 'all',
    'match case': 'match case',
    regexp: 'regexp',
    'by word': 'by word',
    replace: 'replace',
    'replace all': 'replace all',
    close: 'close',
    'Go to line': 'Go to line',
    go: 'go',
    'current match': 'Current match',
    'on line': 'on line',
    'replaced $ matches': 'replaced $ matches',
    'replaced match on line $': 'replaced match on line $',
    'Fold line': 'Fold line',
    'Unfold line': 'Unfold line',
    'Folded lines': 'Folded lines',
    'Unfolded lines': 'Unfolded lines',
    to: 'to',
    'folded code': 'folded code',
    unfold: 'unfold',
    'Control character': 'Control character',
    Completions: 'Completions',
    'Selection deleted': 'Selection deleted',
    Diagnostics: 'Diagnostics',
    'No diagnostics': 'No diagnostics',
  },
  zh: {
    // @codemirror/search — the search panel and its announcements
    Find: '查找',
    Replace: '替换',
    next: '下一个',
    previous: '上一个',
    all: '全部',
    'match case': '区分大小写',
    regexp: '正则表达式',
    'by word': '全字匹配',
    replace: '替换',
    'replace all': '全部替换',
    close: '关闭',
    'Go to line': '转到行',
    go: '转到',
    'current match': '当前匹配',
    'on line': '行',
    'replaced $ matches': '已替换 $ 处匹配',
    'replaced match on line $': '已替换第 $ 行的匹配',
    // @codemirror/language — folding (gutter tooltips, announcements)
    'Fold line': '折叠行',
    'Unfold line': '展开行',
    'Folded lines': '已折叠行',
    'Unfolded lines': '已展开行',
    to: '至',
    'folded code': '已折叠代码',
    unfold: '展开',
    // @codemirror/view, autocomplete, commands, lint (basicSetup surface)
    'Control character': '控制字符',
    Completions: '自动补全',
    'Selection deleted': '已删除所选内容',
    Diagnostics: '诊断',
    'No diagnostics': '没有问题',
  },
};

/**
 * Phrases for EditorState.phrases.of() in the source mode. The source
 * editor is created once and outlives language switches (main.ts only
 * rebuilds the visual editor), so instead of a snapshot the object exposes
 * the strings through getters: EditorState.phrase() does hasOwnProperty +
 * [key] on every call, and each search-panel open or gutter render
 * re-reads the live language (#76).
 */
export function getCmPhrases(): Record<string, string> {
  const live: Record<string, string> = {};
  for (const key of Object.keys(cmPhrases.ru)) {
    Object.defineProperty(live, key, {
      enumerable: true,
      // a key missing from the active dictionary falls back to the English
      // source string, exactly like CodeMirror's own default
      get: () => cmPhrases[current][key] ?? key,
    });
  }
  return live;
}
