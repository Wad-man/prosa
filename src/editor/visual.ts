import { Crepe } from '@milkdown/crepe';
import '@milkdown/crepe/theme/common/style.css';
import '@milkdown/crepe/theme/frame.css';
import { EditorView, keymap } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorState, Prec, type Extension } from '@codemirror/state';
import { tags as t } from '@lezer/highlight';
import { commandsCtx, remarkStringifyOptionsCtx, schemaCtx, SchemaReady, SerializerReady, serializerCtx, editorViewCtx } from '@milkdown/kit/core';
import type { MilkdownPlugin } from '@milkdown/kit/ctx';
import type { NodeType, Node as ProseNode, Slice as ProseMirrorSlice } from '@milkdown/kit/prose/model';
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state';
import { dropPoint } from '@milkdown/kit/prose/transform';
import { Decoration, DecorationSet, type EditorView as ProseMirrorView } from '@milkdown/kit/prose/view';
import { isHistoryTransaction } from '@milkdown/kit/prose/history';
import { headingIdGenerator } from '@milkdown/kit/preset/commonmark';
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener';
import { uploadConfig } from '@milkdown/kit/plugin/upload';
import {
  createCodeBlockCommand,
  turnIntoTextCommand,
  wrapInHeadingCommand,
} from '@milkdown/kit/preset/commonmark';
// the link-tooltip component's command (opens the input tooltip) — NOT the
// commonmark preset's `toggleLinkCommand`, which is a parameterized
// toggleMark(link, payload) and throws without an href payload
import { toggleLinkCommand } from '@milkdown/kit/component/link-tooltip';
import { codeBlockConfig } from '@milkdown/kit/component/code-block';

// #84: the language trigger fallback. @milkdown/components hardcodes
// "Text" (7.22.3 upstream still does); a patch-package patch teaches the
// component to read `defaultLanguageText` from the config slice first.
// Augmenting the origin module (the kit path only re-exports it).
declare module '@milkdown/components/code-block' {
  interface CodeBlockConfig {
    /** localized no-language label for the code-block language trigger */
    defaultLanguageText?: string;
  }
}
import { $remark, $shortcut, $prose, replaceAll } from '@milkdown/kit/utils';
import { rawHtmlTagger, htmlKbdMark, htmlSubMark, htmlSupMark, htmlBlockNode, BR_FORM } from './raw-html';
import { calloutNode, calloutTitleNode, calloutTagger } from './callouts';
import { crepeLocaleConfigs, editorStrings } from './crepe-locale';
import { displaySrc, ensureImageTarget, writeImageFile } from './image-assets';
import { ContextPanel, type PanelClipboardActions } from './context-panel';
import { splitFrontMatter } from '../frontmatter';
import { findRanges, type TextRange } from './search-core';
import {
  applyVisualBlock,
  toggleVisualMark,
  visualUndoRedo,
  visualSelectAll,
  visualSelectionText,
  visualSelectionMarkdown,
  visualDeleteSelection,
  visualInsertMarkdown,
  visualCurrentBlock,
  visualDeleteBlock,
  visualToggleTask,
  visualClearFormatting,
  type BlockId,
  type MarkId,
} from './actions';
import { getLang, getCmPhrases } from '../i18n';

/**
 * Theme for the CodeMirror editor inside code blocks (Crepe's `code-mirror`
 * feature). All colors go through the CSS variables of styles.css, so both
 * themes (and live theme switching) restyle the code without rebuilding this
 * extension.
 *
 * Crepe does NOT replace its default here — it merges `featureConfigs` with
 * the defaults through lodash `defaultsDeep` (crepe.ts), which recurses into
 * arrays and fills missing indexes from the default value (oneDark). The
 * theme entry is therefore kept shape-identical to oneDark's: oneDark's
 * `EditorView.theme(..., {dark: true})` yields a 3-element array whose last
 * element is `EditorView.darkTheme.of(true)`; without our own third element
 * that dark flag leaks in and forces CodeMirror's dark base theme (dark
 * fallback chrome — e.g. the Ctrl+F search panel — in the light app theme).
 * `EditorView.darkTheme.of(false)` occupies that slot instead: the base is
 * light, which is correct for both app themes since our palette never relies
 * on CodeMirror's dark base rules. The panel chrome Crepe does not reskin
 * through its token layer is pinned to variables in the theme below.
 */
const codeBlockTheme: Extension = [
  [
    // spread: the theme entry must stay a flat 3-element array to mirror
    // oneDark's [themeClass, styleModule, darkTheme] shape (see above)
    ...(EditorView.theme({
      '&': { color: 'var(--fg)', backgroundColor: 'transparent' },
      '.cm-content': { caretColor: 'var(--accent)' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
        { backgroundColor: 'var(--sel)' },
      '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--fg-3)', border: 'none' },
      '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--fg) 3.5%, transparent)' },
      '.cm-activeLineGutter': { backgroundColor: 'transparent' },
      '&.cm-focused .cm-matchingBracket': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 18%, transparent)',
        outline: 'none',
      },
      '.cm-tooltip': {
        border: '1px solid var(--border)',
        backgroundColor: 'var(--bg-raised)',
      },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        backgroundColor: 'var(--sel)',
      },
      // The search panel (Ctrl+F from basicSetup) is reskinned by Crepe's
      // code-mirror.css through its token layer (mapped to the variables of
      // styles.css there) — panel, inputs and buttons all follow the app
      // theme. Only the base-theme hairlines Crepe leaves untouched are
      // pinned to variables here; with the light base below they would
      // otherwise stay fixed #ddd/#silver in the dark theme. Same
      // generated-class specificity as the base rules, but mounted later,
      // so these win.
      '.cm-panels-top': { borderBottom: '1px solid var(--border)' },
      '.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
      '.cm-textfield': { border: '1px solid var(--border-strong)' },
    }) as Extension[]),
    // the third element oneDark fills with darkTheme.of(true) — keeps the
    // shapes aligned so defaultsDeep cannot refill it (see header comment)
    EditorView.darkTheme.of(false),
  ],
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.definitionKeyword, t.operatorKeyword], color: 'var(--syn-key)' },
      { tag: [t.string, t.special(t.string), t.character], color: 'var(--syn-str)' },
      { tag: [t.number, t.bool, t.atom], color: 'var(--syn-num)' },
      { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--syn-com)', fontStyle: 'italic' },
      { tag: [t.typeName, t.className, t.namespace], color: 'var(--syn-num)' },
      { tag: t.function(t.variableName), color: 'var(--syn-key)' },
      { tag: t.variableName, color: 'var(--fg)' },
      { tag: t.propertyName, color: 'var(--fg-2)' },
      { tag: [t.operator, t.punctuation, t.bracket], color: 'var(--fg-2)' },
      { tag: t.meta, color: 'var(--fg-2)' },
      { tag: t.link, color: 'var(--accent)', textDecoration: 'underline' },
      { tag: t.strong, fontWeight: '700' },
      { tag: t.emphasis, fontStyle: 'italic' },
      { tag: t.strikethrough, textDecoration: 'line-through' },
    ]),
  ),
  // Ctrl+/ is the app-wide mode toggle (main.ts window handler). basicSetup
  // binds Mod-/ to toggleComment inside code blocks, so a caret there used
  // to BOTH flip the mode and inject a line comment into the code — the
  // same double-fire the source editor swallows (source.ts). Swallow it
  // here too; the window handler still performs the flip.
  Prec.high(keymap.of([{ key: 'Mod-/', run: () => true }])),
  // R7 (#76): Crepe's code-mirror feature creates these CodeMirror
  // instances without any phrases, so their search panel and Fold/Unfold
  // hints stayed English in the RU interface — the same live-getter
  // phrase object the source mode uses (source.ts) localizes them and
  // keeps following the language without a rebuild
  EditorState.phrases.of(getCmPhrases()),
];

/**
 * #33 (lossless round-trip): a plain `| - |` table column is `null`-aligned
 * in mdast, but three stock layers each coerce that null into an explicit
 * `'left'`, and the file then saves as `| :- |` — an alignment it never
 * declared:
 *
 *  1. the gfm cell schema defaults the `alignment` attr to `'left'`;
 *  2. `toDOM` writes `style="text-align: left"` for a null cell
 *     (`value || 'left'`);
 *  3. the milkdown clipboard plugin round-trips every plain-text paste
 *     through PM → DOM → PM, and the DOM parse rule reads that fabricated
 *     style back as an explicit `'left'`.
 *
 * Patching the node specs at registration time cannot work — Crepe's gfm
 * registrations land after any `use()`d plugin's sync phase — so this runs
 * right after SchemaReady and adjusts the built NodeTypes directly: a null
 * default (both the live one and NodeType's cached `defaultAttrs`, which
 * `createAndFill()` with no attrs — new tables, added columns — reads),
 * a DOM render that skips the style for unaligned cells, and a DOM parse
 * that keeps `'left'` only when the markup carries a real `text-align`.
 * `DOMParser.fromSchema`/`DOMSerializer.fromSchema` cache on the schema at
 * first use and capture the toDOM reference then, so the patch drops those
 * caches to stay in effect even if something built them earlier.
 */
const tableAlignmentFix: MilkdownPlugin = (ctx) => {
  return async () => {
    await ctx.wait(SchemaReady);
    const schema = ctx.get(schemaCtx);
    for (const name of ['table_header', 'table_cell'] as const) {
      const type = schema.nodes[name] as
        | (NodeType & {
            attrs: Record<string, { default: unknown }>;
            defaultAttrs: Record<string, unknown> | null;
          })
        | undefined;
      if (!type) continue;

      type.attrs.alignment.default = null;
      if (type.defaultAttrs) {
        type.defaultAttrs = { ...type.defaultAttrs, alignment: null };
      }

      const origToDOM = type.spec.toDOM;
      if (origToDOM) {
        type.spec.toDOM = (node) => {
          const spec = origToDOM(node) as [string, Record<string, unknown>, ...unknown[]];
          if (node.attrs.alignment == null && spec?.[1]?.style) delete spec[1].style;
          return spec;
        };
      }

      type.spec.parseDOM = type.spec.parseDOM?.map((rule) => ({
        ...rule,
        getAttrs: (dom: HTMLElement) => {
          const base = rule.getAttrs ? rule.getAttrs(dom) : null;
          if (!base || typeof base !== 'object') return base ?? null;
          if (base.alignment === 'left' && !dom.style?.textAlign) {
            return { ...base, alignment: null };
          }
          return base;
        },
      }));
    }
    // fromSchema() caches its parser/serializer (with the captured toDOM)
    // on the schema at first use — drop whatever may already be there
    delete (schema as unknown as { cached: Record<string, unknown> }).cached
      ?.domParser;
    delete (schema as unknown as { cached: Record<string, unknown> }).cached
      ?.domSerializer;
  };
};

/**
 * #53 (Obsidian/Typora-style line breaks, owner spec 2026-10-06): Enter is a
 * paragraph (a blank line in the file), Shift+Enter is a plain `\n` inside
 * it. Two stock constructs write anything else into the file:
 *
 *  1. the paragraph serializer emits a literal `<br />` html node for an
 *     EMPTY paragraph — the `remark-preserve-empty-line` plugin ships inside
 *     the default `commonmark` array Crepe uses, and the serializer emits
 *     the placeholder whenever that plugin is injected. So an empty line
 *     typed with a double Enter (and the trailing paragraph the trailing
 *     plugin appends after a code block/table) saved as `<br />`;
 *  2. Shift+Enter inserts a hardbreak with `isInline: false`, which
 *     serializes as `\` + newline (a CommonMark hard break).
 *
 * The soft flavor already exists in milkdown 7.22: a hardbreak with
 * `isInline: true` serializes back as a text `\n` — that is how plain `\n`
 * from existing files survives today. This patch runs right after
 * SchemaReady, in the tableAlignmentFix manner:
 *
 *  - flip the `isInline` default, so the stock Shift-Enter command
 *    (`type.create()` with no attrs) produces the soft flavor. Parsed nodes
 *    carry their explicit attrs, so `\`+`\n` from existing files keeps
 *    round-tripping as the hard flavor;
 *  - pin the DOM rule for a PASTED `<br>` tag to the hard flavor. Without
 *    attrs that rule would now inherit the new default, and a soft break
 *    inside a table cell would serialize as a raw newline, splitting the
 *    table row apart; the hard flavor degrades to a space there — the
 *    stock, safe behavior;
 *  - wrap the paragraph serializer: an empty paragraph serializes as an
 *    empty mdast paragraph (a blank line), never as the `<br />`
 *    placeholder. The parse direction stays stock, so files already saved
 *    with `<br />` by earlier builds still open as empty paragraphs.
 *
 * The serializer dispatch reads `spec.toMarkdown` off the live NodeType
 * specs at serialization time, so these spec patches apply to every later
 * save; the DOM-parse cache is dropped because parseDOM rules are captured
 * when DOMParser.fromSchema first builds (same as tableAlignmentFix).
 */
const lineBreaksFix: MilkdownPlugin = (ctx) => {
  return async () => {
    await ctx.wait(SchemaReady);
    const schema = ctx.get(schemaCtx);

    const hardbreak = schema.nodes.hardbreak as
      | (NodeType & {
          attrs: Record<string, { default: unknown }>;
          defaultAttrs: Record<string, unknown> | null;
        })
      | undefined;
    if (hardbreak) {
      // `create()` fills missing attrs from the cached `defaultAttrs` (and
      // from the live attrs map only for keys present in the passed object),
      // `createAndFill()` reads the cache — patch the map, the cache, and the
      // spec so every construction path sees the soft default
      hardbreak.attrs.isInline.default = true;
      if (hardbreak.defaultAttrs) {
        hardbreak.defaultAttrs = { ...hardbreak.defaultAttrs, isInline: true };
      }
      hardbreak.spec.parseDOM = hardbreak.spec.parseDOM?.map((rule) =>
        rule.tag === 'br' ? { ...rule, getAttrs: () => ({ isInline: false }) } : rule,
      );
    }

    const paragraph = schema.nodes.paragraph as
      | (NodeType & {
          spec: {
            toMarkdown?: {
              match: (node: unknown) => boolean;
              runner: (
                state: { openNode: (type: string) => unknown; closeNode: () => unknown },
                node: { childCount: number },
              ) => void;
            };
          };
        })
      | undefined;
    const stockToMarkdown = paragraph?.spec.toMarkdown;
    if (paragraph && stockToMarkdown) {
      paragraph.spec.toMarkdown = {
        ...stockToMarkdown,
        runner: (state, node) => {
          if (node.childCount === 0) {
            state.openNode('paragraph');
            state.closeNode();
            return;
          }
          stockToMarkdown.runner(state, node);
        },
      };
    }

    // DOMParser captures parseDOM rules when first built — drop whatever may
    // already be cached so the pinned `<br>` rule takes effect
    delete (schema as unknown as { cached: Record<string, unknown> }).cached
      ?.domParser;
    delete (schema as unknown as { cached: Record<string, unknown> }).cached
      ?.domSerializer;
  };
};

/**
 * #53 follow-up (owner report 2026-10-06, "вставляется лишний обратный
 * слеш"): a GitHub-style hard break — two spaces before the newline — was
 * rewritten into the backslash form on every visual round-trip. Both are
 * valid CommonMark hard breaks, but the bytes change and the backslash is
 * visible noise in the file.
 *
 * The flavor is preserved end to end:
 *
 *  - a remark plugin (breakFlavorTagger, registered before Crepe's own
 *    $remark plugins, so it sees the tree first) slices the source at each
 *    break node's position: a slice starting with `\` is the backslash
 *    flavor, one starting with spaces is the two-space flavor. The tag goes
 *    onto `node.data` — the same channel the stock hardbreak parse runner
 *    already reads (`node.data.isInline`);
 *  - the parse runner (patched below, SchemaReady manner) carries the flavor
 *    into a `twoSpace` attr; the serializer runner puts it back onto the
 *    mdast break node as a `twoSpace` prop;
 *  - a custom `handlers.break` in remark-stringify (forwarded through
 *    remarkStringifyOptionsCtx — verified: remark-stringify passes handlers
 *    to mdast-util-to-markdown verbatim) renders the two-space form. The
 *    no-unconditional-eol fallback (setext/table contexts) mirrors the stock
 *    handler's space degradation.
 *
 * Soft breaks (plain `\n`, Shift+Enter) keep their text-node path; the DOM
 * round-trip carries the flavor through a `data-twospace` attribute.
 */
const breakFlavorTagger = $remark('prosa-break-flavor', () => () => {
  return (tree: unknown, file: { value?: unknown }) => {
    const source = typeof file?.value === 'string' ? file.value : '';
    const walk = (node: unknown): void => {
      if (node && typeof node === 'object' && 'type' in node) {
        const n = node as {
          type: string;
          children?: unknown[];
          data?: Record<string, unknown>;
          position?: { start?: { offset?: number }; end?: { offset?: number } };
        };
        if (n.type === 'break' && n.position && n.data?.hardBreakFlavor === undefined) {
          const start = n.position.start?.offset;
          const end = n.position.end?.offset;
          const slice = start != null && end != null ? source.slice(start, end) : '';
          const flavor = slice.startsWith(' ') ? 'twospace' : 'backslash';
          n.data = { ...n.data, hardBreakFlavor: flavor };
        }
        n.children?.forEach(walk);
      }
    };
    walk(tree);
  };
});

/**
 * #80 (lossless, R-035): an `_`-flavored emphasis/strong (`_b_`, `__b__`)
 * was rewritten into the asterisk form on every visual round-trip — mdast
 * carries no delimiter information, and remark-stringify's default marker
 * preference is `*`. milkdown 7.22 already carries the flavor end to end:
 * the composed `remarkMarker` plugin (preset-commonmark) tags each parsed
 * emphasis/strong node with its `marker` (the source byte at the node's
 * opening position), the stock parse runner lifts it into the ProseMirror
 * mark attrs, and the stock serializer runner puts it back onto the mdast
 * node (`withMark(..., {marker})`). The missing link — the serialization
 * side — is filled in two pieces:
 *
 *  - the attention handlers in the remarkStringifyOptions config below
 *    put the node's own marker first in the serializer's preference list
 *    (mdast-util-to-markdown 2.1's attention algorithm — CommonMark
 *    pairing, rule-of-3 and escaping stay the library's business);
 *  - review follow-up (MAJOR): an EDIT can make a `_`-flavored emphasis
 *    intraword (the user deletes the space in `foo _bar_ baz`) —
 *    serialized with `_` first, the library would then encode the
 *    adjacent letters as character references (`fo&#x6F;_&#x62;ar_`).
 *    emphasisIntrawordFix scans the ProseMirror document right before
 *    serialization (the one place with full sibling context) and the
 *    patched serializer runner below then writes an already-degraded `*`
 *    marker for those marks: CommonMark's underscore rule — the flavor
 *    drops when the phrasing outside the boundary is a letter/digit, or
 *    the content inside starts/ends with whitespace.
 *
 * Marks created by typing (Ctrl+I/B) keep the schema default `*`. The
 * clipboard PM→DOM→PM round-trip carries the flavor through a
 * `data-marker` attribute (emphasisMarkerFix below, data-twospace
 * manner).
 */

/**
 * Per-serialization report of `_`-flavored emphasis/strong marks that an
 * edit made intraword (see emphasisIntrawordFix): set by the serializer
 * wrapper, read by the patched toMarkdown runners while the same
 * synchronous serialization runs. Plain WeakSet: ProseMirror marks are
 * immutable values, so object identity is stable across the scan and the
 * serializer walk of the same document.
 */
let intrawordUnderscoreMarks: WeakSet<object> | null = null;

const scanIntrawordUnderscore = (doc: ProseNode): WeakSet<object> => {
  const intraword = new WeakSet<object>();
  const alnum = (ch: string | undefined): boolean => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
  const ws = (ch: string | undefined): boolean => ch !== undefined && /\s/.test(ch);
  // the serialized edge character of an inline child: bare text carries
  // its own edge char, but text wearing emphasis/strong ends in a marker
  // character (punctuation — safe for `_`), and every other leaf (code,
  // html, image, link, …) also ends in punctuation; undeterminable counts
  // as safe
  const edge = (child: ProseNode, side: 'first' | 'last'): string | undefined => {
    if (!child.isText) return undefined;
    if (child.marks.some((m) => m.type.name === 'emphasis' || m.type.name === 'strong')) return undefined;
    const t = child.text ?? '';
    return side === 'first' ? t[0] : t[t.length - 1];
  };
  doc.descendants((node) => {
    if (!node.isTextblock) return true;
    const children: ProseNode[] = [];
    node.forEach((c) => children.push(c));
    for (const name of ['emphasis', 'strong'] as const) {
      const markOf = (c: ProseNode): ProseNode['marks'][number] | null =>
        c.marks.find((m) => m.type.name === name && m.attrs.marker === '_') ?? null;
      let i = 0;
      while (i < children.length) {
        const head = markOf(children[i]);
        if (!head) {
          i += 1;
          continue;
        }
        // one run of consecutive children carrying the same `_` mark
        const run: object[] = [];
        let first: string | undefined;
        let last: string | undefined;
        let j = i;
        for (; j < children.length; j += 1) {
          const m = markOf(children[j]);
          if (!m) break;
          run.push(m);
          const t = children[j].text ?? '';
          if (t) {
            if (first === undefined) first = t[0];
            last = t[t.length - 1];
          }
        }
        const before = i > 0 ? edge(children[i - 1], 'last') : undefined;
        const after = j < children.length ? edge(children[j], 'first') : undefined;
        if (alnum(before) || alnum(after) || ws(first) || ws(last)) {
          for (const m of run) intraword.add(m);
        }
        i = j;
      }
    }
    return true;
  });
  return intraword;
};

/**
 * #80 review follow-up: wraps the serializer so the intraword scan runs
 * with the ProseMirror document in hand right before every serialization
 * (makeLinkReferenceFix manner; the two wrappers compose).
 */
const emphasisIntrawordFix: MilkdownPlugin = (ctx) => {
  return async () => {
    await ctx.wait(SerializerReady);
    const stockSerializer = ctx.get(serializerCtx);
    ctx.set(serializerCtx, (content: ProseNode) => {
      intrawordUnderscoreMarks = scanIntrawordUnderscore(content);
      try {
        return stockSerializer(content);
      } finally {
        intrawordUnderscoreMarks = null;
      }
    });
  };
};

/** #80: the mdast node as the attention handlers see it (see below). */
interface AttentionNode {
  type?: string;
  children?: unknown[];
  marker?: unknown;
}

/** #80: the serializer state surface the stock attention handlers use. */
interface AttentionState {
  options?: { emphasis?: string | null; strong?: string | null };
  enter(construct: string): () => void;
  containerPhrasing(node: unknown, info: unknown): string;
}

/**
 * #80: an mdast-util-to-markdown handler with the `attention` extension
 * point (types.d.ts: "Set as the `attention` field of a handler"), mirroring
 * the stock emphasis/strong handlers — only the marker preference order
 * differs: the node's own `marker` prop comes first (the composed
 * remarkMarker plugin tags it on parse, the patched serializer runner below
 * copies it from the PM mark attrs — already degraded to `*` when an edit
 * made the emphasis intraword), the option default (`*`) otherwise.
 */
type AttentionHandle = {
  (node: AttentionNode, parent: unknown, state: AttentionState, info: unknown): string;
  attention?: (node: AttentionNode, state: AttentionState) => {
    construct: string;
    markers: string[];
    sizes: number[];
  };
  peek?: (node: AttentionNode, parent: unknown, state: AttentionState) => string;
};

const makeAttentionHandler = (construct: 'emphasis' | 'strong'): AttentionHandle => {
  const option = construct === 'emphasis' ? 'emphasis' : 'strong';
  const size = construct === 'strong' ? 2 : 1;
  const fallback = (state: AttentionState): string => state.options?.[option] ?? '*';
  const handler = ((
    node: AttentionNode,
    _parent: unknown,
    state: AttentionState,
    info: unknown,
  ): string => {
    const exit = state.enter('phrasing');
    const value = state.containerPhrasing({ type: 'root', children: [node] }, info);
    exit();
    return value;
  }) as AttentionHandle;
  handler.attention = (node, state) => {
    const marker = node.marker === '_' ? '_' : fallback(state);
    return {
      construct,
      markers: marker === '*' ? ['*', '_'] : ['_', '*'],
      sizes: [size],
    };
  };
  handler.peek = (node, _parent, state) => (node.marker === '_' ? '_' : fallback(state));
  return handler;
};

const emphasisAttentionHandler = makeAttentionHandler('emphasis');
const strongAttentionHandler = makeAttentionHandler('strong');

/**
 * #80 follow-up: the clipboard plugin's PM→DOM→PM round-trip drops the
 * marker (an `<em>`/`<strong>` carries no flavor), so an internally pasted
 * `_b_` would degrade to `*`. The flavor travels through a `data-marker`
 * attribute, hardBreakFlavorFix's data-twospace manner. The toMarkdown
 * runner is also patched to write the ALREADY-DEGRADED marker for marks
 * the intraword scan flagged (see emphasisIntrawordFix) — the mdast
 * attention handlers then never prefer a `_` that CommonMark could not
 * re-parse.
 */
const emphasisMarkerFix: MilkdownPlugin = (ctx) => {
  return async () => {
    await ctx.wait(SchemaReady);
    const schema = ctx.get(schemaCtx);
    for (const name of ['emphasis', 'strong'] as const) {
      // a bare structural shape (no MarkType import — keeps this hunk free
      // of import-line changes): the live spec carries richer stock types,
      // erased via the double assertion like window.__prosaOpen in main.ts
      const type = (schema.marks as unknown as Record<string, unknown>)[name] as
        | {
            spec: {
              toDOM?: (mark: { attrs: Record<string, unknown> }, inline: boolean) => unknown;
              toMarkdown?: {
                match: (mark: unknown) => boolean;
                runner: (
                  state: { withMark: (mark: unknown, type: string, value?: unknown, props?: Record<string, unknown>) => unknown },
                  mark: { attrs: Record<string, unknown> },
                ) => void;
              };
              parseDOM?: {
                tag?: string;
                getAttrs?: (dom: HTMLElement) => Record<string, unknown> | null | false;
              }[];
            };
          }
        | undefined;
      if (!type) continue;

      const stockToMarkdown = type.spec.toMarkdown;
      if (stockToMarkdown) {
        type.spec.toMarkdown = {
          ...stockToMarkdown,
          runner: (state, mark) => {
            const marker =
              mark.attrs.marker === '_' && intrawordUnderscoreMarks?.has(mark) ? '*' : mark.attrs.marker;
            state.withMark(mark, name, undefined, { marker });
          },
        };
      }

      const stockToDOM = type.spec.toDOM;
      if (stockToDOM) {
        type.spec.toDOM = (mark, inline) => {
          const spec = stockToDOM(mark, inline) as
            | [string, Record<string, unknown> | undefined, ...unknown[]]
            | unknown;
          if (mark.attrs.marker === '_' && Array.isArray(spec)) {
            return [spec[0], { ...(spec[1] ?? {}), 'data-marker': '_' }, ...spec.slice(2)];
          }
          return spec;
        };
      }

      type.spec.parseDOM = type.spec.parseDOM?.map((rule) =>
        rule.tag === 'em' || rule.tag === 'i' || rule.tag === 'strong' || rule.tag === 'b'
          ? {
              ...rule,
              getAttrs: (dom: HTMLElement) => {
                // `false` from a stock rule (the `b` font-weight check)
                // rejects the element outright — that verdict stands
                const base = rule.getAttrs?.(dom);
                if (base === false) return base;
                const marker = dom.getAttribute('data-marker') === '_' ? '_' : '*';
                if (!base || typeof base !== 'object') return { marker };
                return { ...base, marker };
              },
            }
          : rule,
      );
    }
    // DOMParser captures parseDOM rules when first built — drop whatever may
    // already be cached (same as tableAlignmentFix)
    delete (schema as unknown as { cached: Record<string, unknown> }).cached?.domParser;
    delete (schema as unknown as { cached: Record<string, unknown> }).cached?.domSerializer;
  };
};

const hardBreakFlavorFix: MilkdownPlugin = (ctx) => {
  return async () => {
    await ctx.wait(SchemaReady);
    const schema = ctx.get(schemaCtx);
    const hardbreak = schema.nodes.hardbreak as
      | (NodeType & {
          attrs: Record<string, { default: unknown; hasDefault?: boolean; validate?: (value: unknown) => void }>;
          defaultAttrs: Record<string, unknown> | null;
          spec: {
            attrs?: Record<string, unknown>;
            parseDOM?: { tag?: string; getAttrs?: (dom: HTMLElement) => Record<string, unknown> | null | false }[];
            parseMarkdown?: {
              match: (node: unknown) => boolean;
              runner: (
                state: { addNode: (type: unknown, attrs?: unknown) => unknown },
                node: { data?: { isInline?: boolean; hardBreakFlavor?: string; htmlRaw?: string } },
                type: unknown,
              ) => void;
            };
            toMarkdown?: {
              match: (node: unknown) => boolean;
              runner: (
                state: { addNode: (type: string, value?: unknown, children?: unknown, props?: Record<string, unknown>) => unknown },
                node: { attrs: Record<string, unknown> },
              ) => void;
            };
            toDOM?: (node: { attrs: Record<string, unknown> }) => unknown;
          };
        })
      | undefined;
    if (!hardbreak) return;

    // #61: `htmlRaw` is the fourth flavor — an inline `<br>` variant kept as
    // its original bytes ('' = not an HTML break). The toMarkdown branch
    // below emits an mdast `html` node (written verbatim) instead of a
    // `break`, so the file never learns about `\` or two spaces.
    hardbreak.spec.attrs = { ...hardbreak.spec.attrs, twoSpace: { default: false, validate: 'boolean' }, htmlRaw: { default: '', validate: 'string' } };
    hardbreak.attrs.twoSpace = { hasDefault: true, default: false };
    hardbreak.attrs.htmlRaw = { hasDefault: true, default: '' };
    if (hardbreak.defaultAttrs) {
      hardbreak.defaultAttrs = { ...hardbreak.defaultAttrs, twoSpace: false, htmlRaw: '' };
    }

    const parse = hardbreak.spec.parseMarkdown!;
    hardbreak.spec.parseMarkdown = {
      ...parse,
      runner: (state, node, type) => {
        state.addNode(type, {
          isInline: Boolean(node.data?.isInline),
          twoSpace: node.data?.hardBreakFlavor === 'twospace',
          htmlRaw: node.data?.hardBreakFlavor === 'html' ? String(node.data?.htmlRaw ?? '') : '',
        });
      },
    };

    const toMarkdown = hardbreak.spec.toMarkdown!;
    hardbreak.spec.toMarkdown = {
      ...toMarkdown,
      runner: (state, node) => {
        if (node.attrs.htmlRaw) {
          state.addNode('html', undefined, node.attrs.htmlRaw);
        } else if (node.attrs.isInline) {
          state.addNode('text', undefined, '\n');
        } else if (node.attrs.twoSpace) {
          state.addNode('break', undefined, undefined, { twoSpace: true });
        } else {
          state.addNode('break');
        }
      },
    };

    // carry the flavor through the clipboard PM→DOM→PM round-trip
    const stockToDOM = hardbreak.spec.toDOM;
    if (stockToDOM) {
      hardbreak.spec.toDOM = (node) => {
        const spec = stockToDOM(node) as [string, Record<string, unknown>, ...unknown[]];
        if (node.attrs.twoSpace && Array.isArray(spec) && spec[1]) {
          spec[1]['data-twospace'] = 'true';
        }
        if (node.attrs.htmlRaw && Array.isArray(spec) && spec[1]) {
          spec[1]['data-htmlraw'] = String(node.attrs.htmlRaw);
        }
        return spec;
      };
    }
    hardbreak.spec.parseDOM = hardbreak.spec.parseDOM?.map((rule) =>
      rule.tag === 'br'
        ? {
            ...rule,
            // `isInline: false` is lineBreaksFix's pin (a DOM `<br>` is the
            // hard flavor; without it the new default would soften every
            // break on the clipboard round-trip) — keep it AND read the
            // two-space / #61 html flavors back
            getAttrs: (dom: HTMLElement) => ({
              isInline: false,
              twoSpace: dom.getAttribute('data-twospace') === 'true',
              htmlRaw: (() => { const raw = dom.getAttribute('data-htmlraw') ?? ''; return BR_FORM.test(raw) ? raw : ''; })(),
            }),
          }
        : rule,
    );

    delete (schema as unknown as { cached: Record<string, unknown> }).cached?.domParser;
    delete (schema as unknown as { cached: Record<string, unknown> }).cached?.domSerializer;
  };
};

/**
 * #54 (image round-trip, critical): Crepe's image-block design destroys image
 * metadata by construction. Its parse runner reads `caption` from the mdast
 * `title` (null for `![alt](url)` without a title → PM rejects null for a
 * string attr → the parser's addNode catches the RangeError and silently
 * DROPS the image — several images in a document, only titled ones survive),
 * and it stashes the block's UI resize `ratio` IN THE ALT TEXT
 * (`Number(node.alt || 1)`), while the serializer writes alt back as
 * `ratio.toFixed(2)` — every save rewrites `![alt](…)` into `![1.00](…)`.
 *
 * This patch runs right after SchemaReady, in the tableAlignmentFix manner:
 *
 *  - give image-block a real `alt` attr (added post-build: the live attrs map
 *    + `Attribute` instance + the cached `defaultAttrs`, which `create()`
 *    reads on the map and `createAndFill()` on the cache);
 *  - parse runner: null-guard title/alt, keep the caption↔title mapping
 *    (that's the component's UX: the caption input edits the title), ratio
 *    starts at 1 — UI state no longer leaks into the file through alt;
 *  - serializer: alt is the alt, title only when a caption exists;
 *  - the stock inline `image` node has the same null crash (`title` and
 *    `alt` come straight from mdast where they are null when absent), and
 *    its DOM parse rule fabricates `title` from `alt` on the clipboard
 *    PM→DOM→PM round-trip — both patched here too.
 *
 * The parser/serializer dispatch read the specs off the live NodeTypes at
 * operation time, so these runners apply to every later parse/serialization
 * (same guarantee lineBreaksFix relies on).
 */
const imagesFix: MilkdownPlugin = (ctx) => {
  return async () => {
    await ctx.wait(SchemaReady);
    const schema = ctx.get(schemaCtx);

    type Patchable = NodeType & {
      attrs: Record<string, { default: unknown; hasDefault?: boolean; validate?: (value: unknown) => void }>;
      defaultAttrs: Record<string, unknown> | null;
      spec: {
        attrs?: Record<string, unknown>;
        parseDOM?: { tag?: string; getAttrs?: (dom: HTMLElement) => Record<string, unknown> | null | false }[];
        parseMarkdown?: {
          match: (node: unknown) => boolean;
          runner: (
            state: { addNode: (type: unknown, attrs?: unknown) => unknown; openNode: (type: string) => unknown; closeNode: () => unknown },
            node: { url?: unknown; alt?: unknown; title?: unknown },
            type: unknown,
          ) => void;
        };
        toMarkdown?: {
          match: (node: unknown) => boolean;
          runner: (
            state: { addNode: (type: string, value?: unknown, children?: unknown, props?: Record<string, unknown>) => unknown; openNode: (type: string) => unknown; closeNode: () => unknown },
            node: { attrs: Record<string, unknown> },
          ) => void;
        };
      };
    };
    const asString = (v: unknown): string => (typeof v === 'string' ? v : '');

    const imageBlock = schema.nodes['image-block'] as Patchable | undefined;
    if (imageBlock) {
      imageBlock.spec.attrs = { ...imageBlock.spec.attrs, alt: { default: '', validate: 'string' } };
      // prosemirror-model keeps its Attribute class private — the shape it
      // reads (hasDefault/default; validate is optional and every writer of
      // this attr is below) is all that's needed; `isRequired` stays absent,
      // which `hasRequiredAttrs` treats as "has a default" — correct here
      imageBlock.attrs.alt = { hasDefault: true, default: '' };
      if (imageBlock.defaultAttrs) {
        imageBlock.defaultAttrs = { ...imageBlock.defaultAttrs, alt: '' };
      }

      const parse = imageBlock.spec.parseMarkdown!;
      imageBlock.spec.parseMarkdown = {
        ...parse,
        runner: (state, node, type) => {
          state.addNode(type, {
            src: asString(node.url),
            caption: asString(node.title),
            ratio: 1,
            alt: asString(node.alt),
          });
        },
      };

      const toMarkdown = imageBlock.spec.toMarkdown!;
      imageBlock.spec.toMarkdown = {
        ...toMarkdown,
        runner: (state, node) => {
          state.openNode('paragraph');
          state.addNode('image', undefined, undefined, {
            title: (node.attrs.caption as string) || null,
            url: node.attrs.src,
            alt: (node.attrs.alt as string) || '',
          });
          state.closeNode();
        },
      };

      imageBlock.spec.parseDOM = imageBlock.spec.parseDOM?.map((rule) =>
        rule.tag === 'img[data-type="image-block"]'
          ? {
              ...rule,
              getAttrs: (dom: HTMLElement) => {
                const base = rule.getAttrs?.(dom);
                if (!base || typeof base !== 'object') return base ?? null;
                return { ...base, alt: dom.getAttribute('alt') || '' };
              },
            }
          : rule,
      );
    }

    const image = schema.nodes['image'] as Patchable | undefined;
    if (image) {
      const parse = image.spec.parseMarkdown!;
      image.spec.parseMarkdown = {
        ...parse,
        runner: (state, node, type) => {
          state.addNode(type, {
            src: asString(node.url),
            alt: asString(node.alt),
            title: asString(node.title),
          });
        },
      };
      // `title || alt` fabricates a title for every DOM image without one —
      // after the clipboard round-trip the save would write `![alt](url "alt")`
      image.spec.parseDOM = image.spec.parseDOM?.map((rule) =>
        rule.tag === 'img[src]'
          ? {
              ...rule,
              getAttrs: (dom: HTMLElement) => ({
                src: dom.getAttribute('src') || '',
                alt: dom.getAttribute('alt') || '',
                title: dom.getAttribute('title') || '',
              }),
            }
          : rule,
      );
    }

    // parseDOM rules are captured when DOMParser.fromSchema first builds —
    // drop whatever may already be cached (same as tableAlignmentFix)
    delete (schema as unknown as { cached: Record<string, unknown> }).cached?.domParser;
    delete (schema as unknown as { cached: Record<string, unknown> }).cached?.domSerializer;
  };
};

/**
 * #55 (link reference definitions vanish): milkdown's commonmark preset runs
 * `remark-inline-links`, which resolves every `[text][id]` reference into an
 * inline link AND splices all `definition` nodes out of the tree — the model
 * never sees them, so every save silently deletes `[id]: url` blocks and the
 * `[//]: # (comment)` trick. Restoring them inside the model is not possible
 * without a schema rebuild, so this fix works at the two boundaries the app
 * owns:
 *
 *  - capture: every whole-document markdown source (open, mode switch,
 *    `setMarkdown`) and every plain-text paste are scanned for
 *    definition-looking lines OUTSIDE fenced/indented code; the raw line is
 *    stored byte-exact, keyed by the normalized identifier (first wins, as
 *    in CommonMark). Pasted fragments only ADD definitions (a document's own
 *    defs can't be deleted from visual mode — they're invisible there);
 *  - restore: the serializer slice is wrapped to append the captured block
 *    back when (and only when) the WHOLE document is serialized — a fragment
 *    copy must not drag the document's definitions along. References
 *    themselves still serialize inline (the audit's accepted compromise:
 *    bytes change at the reference, the definition survives, position moves
 *    to the end of the document).
 *
 * Known heuristic limits (L1, documented in #55): titles on the line AFTER
 * the destination, definitions inside blockquotes, and definition-looking
 * lines inside html blocks are not captured. The block is re-emitted at the
 * document end, which is a stable round-trip position (a reopen recaptures
 * it there and re-emits the same bytes).
 */
const makeLinkReferenceFix = (getDefinitions: () => Map<string, string>): MilkdownPlugin => (ctx) => {
  return async () => {
    await ctx.wait(SerializerReady);
    const stockSerializer = ctx.get(serializerCtx);
    ctx.set(serializerCtx, (content: ProseNode) => {
      const markdown = stockSerializer(content);
      // only the whole document is normalized and carries its definitions
      // block back — partial copies and ranged serializations stay untouched.
      // The view does not exist yet while the editor state boots (the listener
      // plugin already serializes during EditorState.create): without the
      // guard those early serializations would crash reading view.state
      const view = ctx.get(editorViewCtx) as { state?: { doc: ProseNode } } | undefined;
      // the slice holds a throwing placeholder until the real view mounts
      if (!view || typeof view !== 'object' || !view.state || !content.eq(view.state.doc)) {
        return markdown;
      }
      const body = markdown.replace(/\s+$/, '');
      const defs = [...getDefinitions().values()];
      if (defs.length === 0) return body ? `${body}\n` : '';
      return body
        ? `${body}\n\n${defs.join('\n')}\n`
        : `${defs.join('\n')}\n`;
    });
  };
};

/**
 * #118: a paste over the whole document swaps the link definitions — and the
 * swap must follow the undo history. It cannot happen in the paste capture
 * phase: there it outlives Ctrl+Z (the text comes back, the definitions do
 * not, and the next save drops them from the file — v0.3.3 diff review). The
 * capture phase only records the moment; this plugin swaps the definitions
 * when the replacing transaction lands and restores them whenever the
 * document is undone or redone back into either branch (document content is
 * the key: Ctrl+Z rebuilds the old content, never the old Map).
 */
const definitionsHistoryKey = new PluginKey<number>('prosaDefinitionsHistory');

const makeDefinitionsHistory = (
  onUpdate: (view: ProseMirrorView, prevDoc: ProseNode, undoneOrRedone: boolean) => void,
) =>
  $prose(
    () =>
      new Plugin({
        key: definitionsHistoryKey,
        // counts undo/redo transactions; the view compares the counter
        // between updates. Only those may switch the definitions — a
        // document rebuilt by typing must not pick up an older state's
        // Map just because the content happens to match
        state: {
          init: () => 0,
          apply: (tr, value) => (isHistoryTransaction(tr) ? value + 1 : value),
        },
        // start from the state's own count: a view recreated over a kept
        // state must not read its first edit as an undo
        view: (view) => {
          let seen = definitionsHistoryKey.getState(view.state) ?? 0;
          return {
            update: (view, prevState) => {
              const count = definitionsHistoryKey.getState(view.state) ?? 0;
              const history = count !== seen;
              seen = count;
              onUpdate(view, prevState.doc, history);
            },
          };
        },
      }),
  );

/**
 * A link reference definition, outside code fences/indented code (#55).
 * Footnote definitions `[^id]: …` are a different mdast node (Crepe keeps
 * them in the model) and must NOT match — without the `^` guard they would
 * be re-emitted by the serializer on top of their own stock serialization,
 * duplicating on every edit/save cycle (review B1).
 */
const DEFINITION_LINE =
  /^ {0,3}\[(?!\^)((?:\\.|[^\\[\]])+)\]:\s*(?:<[^<>]*>|\S+)\s*(?:"[^"]*"|'[^']*'|\([^)]*\))?\s*$/;

/** Lines after which a definition may START (CommonMark: a definition cannot interrupt a paragraph). */
const DEF_CONTEXT_LINE = /^ {0,3}(?:#{1,6}\s|=+\s*$|(-{3,}|\*{3,}|_{3,})\s*$)/;

/** See makeLinkReferenceFix: capture definition lines from raw markdown. */
function captureDefinitions(markdown: string, store: Map<string, string>, reset: boolean): void {
  if (reset) store.clear();
  let fence: { marker: string; length: number } | null = null;
  // a definition can only start the line flow: at the document start, after
  // a blank line, another definition, or a block that closes a paragraph
  // (heading / setext underline / thematic break / closing fence). A
  // definition-looking line continuing a paragraph, list item or table row
  // is plain text there — capturing it would duplicate it on save (review M1)
  let defAllowed = true;
  for (const line of markdown.split(/\r?\n/)) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      // a closing fence is the fence marker alone, at least as long as the opener
      if (fenceMatch && fenceMatch[1][0] === fence.marker && fenceMatch[1].length >= fence.length && line.trim() === fenceMatch[1]) {
        fence = null;
        defAllowed = true;
      }
      continue;
    }
    if (fenceMatch) {
      fence = { marker: fenceMatch[1][0], length: fenceMatch[1].length };
      continue;
    }
    if (line.trim() === '') {
      defAllowed = true;
      continue;
    }
    if (/^ {4,}/.test(line)) continue; // indented code block content
    const match = defAllowed && DEFINITION_LINE.exec(line);
    if (match) {
      // CommonMark identifier normalization; first definition wins, as in remark
      const key = match[1].trim().toLowerCase().replace(/\s+/g, ' ');
      if (!store.has(key)) store.set(key, line.trim());
      continue;
    }
    defAllowed = DEF_CONTEXT_LINE.test(line);
  }
}

/** mdast-util-to-markdown's patternInScope, inlined for the break handler. */
function patternInScope(
  stack: string[],
  pattern: { inConstruct?: string | string[] | null; notInConstruct?: string | string[] | null },
): boolean {
  return listInScope(stack, pattern.inConstruct, true) && !listInScope(stack, pattern.notInConstruct, false);
}

function listInScope(stack: string[], list: string | string[] | null | undefined, none: boolean): boolean {
  if (!list || list.length === 0) return none;
  for (const item of Array.isArray(list) ? list : [list]) {
    if (stack.includes(item)) return true;
  }
  return false;
}

/**
 * #32: find & replace in the visual/reading pane. The bar in search.ts owns
 * the query and the active-match index; this plugin mirrors them into
 * ProseMirror as inline decorations. Matches are computed over the
 * concatenated TEXT of the document — the visible prose, not the markdown
 * source (in the visual mode the syntax is not on screen; searching the
 * rendered text is what a reader expects).
 *
 * The concatenation joins textblocks with a `\n` separator: the query
 * comes from a single-line input and can never contain one, so a match can
 * never span two blocks — every match range is inside a single textblock
 * and replaceWith() with a text node is always structurally valid.
 */
interface VisualSearchState {
  query: string;
  caseSensitive: boolean;
  active: number;
  matches: TextRange[];
}

const VISUAL_SEARCH_EMPTY: VisualSearchState = {
  query: '',
  caseSensitive: false,
  active: -1,
  matches: [],
};

const visualSearchKey = new PluginKey<VisualSearchState>('prosa-visual-search');

function computeVisualMatches(doc: ProseNode, query: string, caseSensitive: boolean): TextRange[] {
  if (!query) return [];
  // spans[i] maps a slice of the concatenated text back to document
  // positions: [spans[i].start, spans[i].start + text.length)
  let text = '';
  const spans: { start: number; pos: number; size: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      text += '\n';
    } else if (node.isText && node.text) {
      spans.push({ start: text.length, pos, size: node.text.length });
      text += node.text;
    } else if (node.isLeaf) {
      // inline atoms (image, hardbreak…) are NOT searchable text — a match
      // must never span them, or replaceWith() would swallow the atom
      text += '\uFFFC';
    }
    return true;
  });
  const mapIndex = (index: number): number | null => {
    let lo = 0;
    let hi = spans.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = spans[mid];
      if (index < s.start) hi = mid - 1;
      else if (index >= s.start + s.size) lo = mid + 1;
      else return s.pos + (index - s.start);
    }
    return null; // the separator region — no match can land here by construction
  };
  const out: TextRange[] = [];
  for (const r of findRanges(text, query, caseSensitive)) {
    const from = mapIndex(r.from);
    const to = mapIndex(r.to - 1);
    if (from === null || to === null) continue;
    out.push({ from, to: to + 1 });
  }
  return out;
}

const visualSearchPlugin = new Plugin({
  key: visualSearchKey,
  state: {
    init: () => VISUAL_SEARCH_EMPTY,
    apply: (tr, prev) => {
      const meta = tr.getMeta(visualSearchKey) as Partial<VisualSearchState> | undefined;
      if (!meta && !tr.docChanged) return prev;
      const next = meta ? { ...prev, ...meta } : prev;
      return { ...next, matches: computeVisualMatches(tr.doc, next.query, next.caseSensitive) };
    },
  },
  props: {
    decorations(state) {
      const s = visualSearchKey.getState(state);
      if (!s || !s.query) return DecorationSet.empty;
      const parts = s.matches.map((m, i) =>
        Decoration.inline(m.from, m.to, { class: i === s.active ? 'prosa-search-hit-active' : 'prosa-search-hit' }),
      );
      return DecorationSet.create(state.doc, parts);
    },
  },
});

/**
 * Visual mode: Milkdown (Crepe) — live WYSIWYG rendering of the whole document.
 * Source-on-focus (Typora-style raw markdown under the cursor) is a roadmap
 * goal, not implemented yet — stock Crepe never reveals the raw markup.
 */
export class VisualEditor {
  private crepe: Crepe | null = null;
  private root: HTMLElement | null = null;
  private onChange: (() => void) | null = null;
  private panel: ContextPanel | null = null;
  private panelClipboard: PanelClipboardActions | null = null;
  // #66: the reading mode — this same instance with `editable` off
  private readonly = false;
  // #154: the markdown string this instance currently holds (null = unknown,
  // e.g. mid-rebuild). setMarkdown is called on EVERY source→visual switch
  // and split-preview sync even when the text did not change — a redundant
  // whole-doc replace re-mounts Crepe's Vue features (block-edit, link-tip)
  // and the previous mounts leak their DOM listeners (K6), besides the
  // re-parse cost itself (P4). Identical content = nothing to do.
  private lastMd: string | null = null;
  // true only for the ticks inside setMarkdown's own replace dispatch
  private applyingReplace = false;
  // #45: the live ProseMirror view — the drop capture handler below needs
  // synchronous access across Crepe rebuilds (re-set on every create)
  private pmView: ProseMirrorView | null = null;

  // The link-edit tooltip's own Escape handler sits on its <input> (and stops
  // propagation there), but after Ctrl+K the focus can remain in the editor —
  // there Escape dies and the tooltip stays open. Catch it before the editor
  // and hand it to the input: focusing the input first both lets the
  // component's own cancel path run on the re-dispatched key and makes this
  // same listener ignore that synthetic key (the tooltip-contains-focus
  // guard) — re-dispatching without the focus change loops forever, as the
  // capture listener keeps eating its own event.
  private escapeLinkTooltip = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    const tooltip = this.root?.querySelector('.milkdown-link-edit[data-show="true"]');
    if (!tooltip || tooltip.contains(document.activeElement)) return;
    // only when the editor surface itself has focus: a modal dialog opened
    // on top (About, hotkeys) must keep Escape for itself
    if (!this.root?.contains(document.activeElement)) return;
    const input = tooltip.querySelector('input');
    if (!input) return;
    e.preventDefault();
    e.stopPropagation();
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
  };

  // #59 (internal anchors): headings already carry auto-IDs (the stock
  // sync-heading-id plugin assigns them on every doc change and heading toDOM
  // writes them into the DOM), but nothing intercepted `[text](#id)` clicks —
  // the WebView shelled them out to the system browser. This capture-phase
  // handler always cancels the navigation for `#`-links; inside the editor
  // body it only FOLLOWS the anchor on Ctrl/Cmd+click (Typora/Obsidian/VS
  // Code convention — a plain click keeps editing the link text: the caret
  // lands there on mousedown, which preventDefault on click doesn't touch).
  // Outside the body (the link tooltip's preview anchor) a plain click
  // follows — and so does a plain click anywhere in the reading mode (#66:
  // nothing to edit there). Targets use the GFM slug; duplicate headings get our `-#k`
  // suffixes, so a GitHub-style `#slug-1` falls back to the second heading
  // with that slug (GitHub numbers duplicates 1, 2, … starting at the second).
  private anchorClickHandler = (e: MouseEvent) => {
    const anchor = (e.target as Element | null)?.closest?.('a[href^="#"]') as HTMLAnchorElement | null;
    if (!anchor) return;
    e.preventDefault();
    const inEditorBody = anchor.closest('.ProseMirror') !== null;
    if (inEditorBody && !this.readonly && !e.ctrlKey && !e.metaKey) return;
    let id = '';
    try {
      id = decodeURIComponent(anchor.hash.slice(1));
    } catch {
      return; // malformed percent-encoding — nothing to scroll to
    }
    if (!id || !this.root) return;
    let target: Element | null = this.root.querySelector(`[id="${CSS.escape(id)}"]`);
    if (!target) {
      const gh = /^(.*)-(\d+)$/.exec(id);
      if (gh) {
        const duplicates = [...this.root.querySelectorAll('[id]')].filter(
          (el) => el.id === gh[1] || el.id.startsWith(`${gh[1]}-#`),
        );
        // gh[2] = 1 means the SECOND heading with the slug (GitHub numbers from the second occurrence)
        target = duplicates[Number(gh[2])] ?? null;
      }
    }
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // #64: footnotes render (`sup` reference ↔ `dl` definition, both carry
  // data-label) but nothing is clickable. Obsidian-style navigation: a plain
  // click on the reference jumps to its definition — the marker is
  // contenteditable=false, so a plain click has no editing meaning to steal.
  // The way back (owner follow-up: Ctrl+click on the label was invisible) is
  // a plain click on the definition's number (dt) or on the "↩" that CSS
  // paints after it (`dl::after`, styles.css): it scrolls to the first
  // reference of that label. The dt is not editable content — it is the
  // node's toDOM mirror of the label outside the contentDOM (dd), so a plain
  // click there steals nothing in the visual editor either. The arrow is a
  // pseudo-element (the nodeView rebuilds the dl on every transaction, so no
  // DOM can be injected there): its clicks land on the dl itself, told apart
  // from gap clicks by lying past the dd's right edge. A missing definition
  // or reference is a silent no-op. Labels are matched by iteration, not an
  // attribute selector — a footnote label may contain quotes.
  private footnoteClickHandler = (e: MouseEvent) => {
    const target = e.target as Element | null;
    const byLabel = (sel: string, label: string): Element | null =>
      [...(this.root?.querySelectorAll(sel) ?? [])].find(
        (el) => el.getAttribute('data-label') === label,
      ) ?? null;
    const ref = target?.closest?.('sup[data-type="footnote_reference"]');
    if (ref) {
      e.preventDefault();
      const def = byLabel('dl[data-type="footnote_definition"]', ref.getAttribute('data-label') ?? '');
      def?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (def) this.flashTarget(def);
      return;
    }
    const dl = target?.closest?.('dl[data-type="footnote_definition"]');
    if (!dl || !target) return;
    let onBack = target.closest('dl[data-type="footnote_definition"] > dt')?.parentElement === dl;
    if (!onBack && target === dl) {
      const dd = dl.querySelector(':scope > dd');
      onBack = dd !== null && e.clientX >= dd.getBoundingClientRect().right;
    }
    if (!onBack) return;
    e.preventDefault();
    const back = byLabel('sup[data-type="footnote_reference"]', dl.getAttribute('data-label') ?? '');
    back?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (back) this.flashTarget(back);
  };

  // #64: the landing-point highlight. The footnote definition's DOM is
  // recreated by its nodeView on every ProseMirror transaction (verified: a
  // plain click on an unrelated paragraph replaces the dl node), so a class
  // painted on the target dies with it. Instead an overlay outside the
  // editor tree — fixed, tracked to the target's live rect by rAF — follows
  // the element through the smooth scroll and survives node replacement
  // (if the node is replaced mid-flash, isConnected ends the loop).
  private flashTarget(el: Element): void {
    const overlay = document.createElement('div');
    overlay.className = 'prosa-flash-overlay';
    document.body.appendChild(overlay);
    const end = performance.now() + 1250;
    const track = () => {
      if (!el.isConnected || performance.now() > end) {
        overlay.remove();
        return;
      }
      const r = el.getBoundingClientRect();
      overlay.style.width = `${Math.max(r.width, 8)}px`;
      overlay.style.height = `${Math.max(r.height, 8)}px`;
      overlay.style.transform = `translate(${r.left}px, ${r.top}px)`;
      requestAnimationFrame(track);
    };
    requestAnimationFrame(track);
  };

  // #65: an inline image whose fetch fails (dead URL — a 404 HTML page gets
  // ORB-blocked, offline files, hotlink protection) collapses to an invisible
  // 0×0: the component forces display:block, and Chromium only paints alt
  // text for broken *inline* images, so the paragraph reads as empty. Capture
  // error/load on the container — resource errors don't bubble, but they do
  // pass through ancestors in the capture phase. The sweep is a safety net
  // for failures that complete before the first paint.
  private imageStatusHandler = (e: Event) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('image-inline')) return;
    const span = img.closest<HTMLElement>('span.milkdown-image-inline');
    if (!span) return;
    if (e.type === 'error') {
      this.markImageBroken(span, img);
    } else {
      span.classList.remove('prosa-img-broken');
      delete span.dataset.prosaImg;
    }
  };

  private markImageBroken(span: HTMLElement, img: HTMLImageElement): void {
    span.classList.add('prosa-img-broken');
    // alt text is content, not UI chrome — no i18n string involved
    span.dataset.prosaImg =
      img.getAttribute('alt') || img.getAttribute('src') || '';
  }

  private sweepBrokenImages(): void {
    for (const img of this.root?.querySelectorAll('img.image-inline') ?? []) {
      if (!(img instanceof HTMLImageElement)) continue;
      if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) {
        this.markImageBroken(
          img.closest<HTMLElement>('span.milkdown-image-inline') ?? img,
          img,
        );
      }
    }
  }

  // #55: definitions captured from every parsed markdown source (see
  // makeLinkReferenceFix). Instance-level: one editor = one document.
  private definitions = new Map<string, string>();

  private captureDefinitions(markdown: string, reset: boolean): void {
    captureDefinitions(markdown, this.definitions, reset);
  }

  // #55: see create(); code blocks (Crepe's code-mirror feature) and the
  // component input fields (image caption, link tooltip) paste raw —
  // definition-looking lines there are content, not definitions. Rich-text
  // pastes (text/html from browsers/mail/word) go down the HTML path and
  // their plain-text shadow is not markdown to scan either.
  private pasteCaptureHandler = (e: ClipboardEvent) => {
    const target = e.target as Element | null;
    if (target?.closest?.('.cm-editor, pre, code, input, textarea')) return;
    const data = e.clipboardData;
    if (!data) return;
    const types = Array.from(data.types ?? []);
    const text = data.getData('text/plain');
    // #49 (R2): a whole document pasted into the empty editor carries its
    // front-matter — ProseMirror's own paste would chew the fences into a
    // thematic break and the fields into a setext heading, on the PLAIN
    // path and just as much on the rich one (VS Code/GitHub/browsers put a
    // text/html flavor next to the markdown). The carve therefore runs
    // before the html branch; its own emptiness check (R4) makes it a
    // cheap no-op for ordinary rich pastes into a non-empty document. The
    // stock html path (and its skipped definitions scan, #55) is untouched
    // for everything else.
    if (text && !this.readonly && this.carvePastedFrontMatter(text)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // #118: a paste over a whole-document selection REPLACES the document —
    // its old definitions lose every reference and must not ride along into
    // the new content (they would serialize back into the file on save). A
    // partial replace keeps them: the surviving text may still reference
    // them, and in visual mode there is no other way for a def to exist.
    // The swap itself waits for the replacing transaction (see
    // definitionsHistoryUpdate): done here, it would outlive Ctrl+Z. It runs
    // before the html branch — a rich paste replaces the document just the
    // same. Most rich pastes carry no markdown in their plain-text shadow,
    // hence null; a copy made in ProseMirror (data-pm-slice) does — the
    // definitions included.
    const rich = types.includes('text/html');
    const fromProseMirror = rich && data.getData('text/html').includes('data-pm-slice');
    if (this.stageWholeDocReplace(rich && !fromProseMirror ? null : text)) return;
    if (rich) return;
    const before = this.definitions.size;
    captureDefinitions(text, this.definitions, false);
    // a definitions-only paste changes nothing in the model (they are
    // consumed invisibly), so the change listener never fires and the save
    // would write the untouched raw bytes back, dropping them — mark edited
    if (this.definitions.size > before) this.onChange?.();
  };

  // #118: the link definitions sit outside the ProseMirror history, so which
  // document carried which definitions is tracked by document content — see
  // makeDefinitionsHistory. A state is one definitions Map plus every
  // document known to have carried it: history may compose a replacement
  // with the typing next to it, so a single anchor per side is not enough.
  // The current state is the last one; its Map is `this.definitions`.
  private defsStates: { defs: Map<string, string>; docs: ProseNode[] }[] = [];
  private pendingReplace: { doc: ProseNode; pasted: Map<string, string> } | null = null;

  /** The document was replaced outside the paste path (open, mode switch,
   *  rebuild): nothing of the old document's history can come back. */
  private resetDefinitionsHistory(): void {
    this.pendingReplace = null;
    this.defsStates = [];
  }

  /** #118: an insertion about to replace the whole document — remember the
   *  moment for the swap that follows the replacing transaction (see
   *  definitionsHistoryUpdate). `markdown` is the plain text being inserted,
   *  or null when there is none to scan (a rich paste). Returns false — and
   *  changes nothing — when part of the document survives the insertion. */
  private stageWholeDocReplace(markdown: string | null): boolean {
    if (this.readonly || !this.crepe) return false;
    let staged = false;
    this.crepe.editor.action((ctx) => {
      const state = ctx.get(editorViewCtx).state;
      const whole =
        !state.selection.empty &&
        state.selection.from <= 0 &&
        state.selection.to >= state.doc.content.size;
      if (!whole) return;
      const pasted = new Map<string, string>();
      if (markdown !== null) captureDefinitions(markdown, pasted, false);
      this.pendingReplace = { doc: state.doc, pasted };
      staged = true;
    });
    if (staged) {
      // the editor applies an insertion synchronously; one it swallows (or
      // refuses), or one that rebuilds the very same content, replaces
      // nothing — the old definitions stay
      setTimeout(() => {
        this.pendingReplace = null;
      }, 0);
    }
    return staged;
  }

  private definitionsHistoryUpdate = (
    view: ProseMirrorView,
    prevDoc: ProseNode,
    undoneOrRedone: boolean,
  ): void => {
    const doc = view.state.doc;
    const pending = this.pendingReplace;
    if (pending) {
      // a transaction before the replacing one (a selection change, say)
      // leaves the document as it was — keep waiting for the replacement.
      // Content equal to the document is no replacement either: the
      // definitions in place stay (pasting the same text with different
      // definitions loses those — the one trade-off of this rule)
      if (doc.eq(pending.doc)) return;
      this.pendingReplace = null;
      // the outgoing state must know the document it is losing: nothing
      // guarantees a transaction between that document's last change and
      // the replacement (the Edit-menu paste reads the clipboard first)
      const outgoing = this.defsStates[this.defsStates.length - 1];
      if (!outgoing || outgoing.defs !== this.definitions) {
        this.defsStates.push({ defs: this.definitions, docs: [] });
      }
      const before = this.defsStates[this.defsStates.length - 1];
      if (before.docs[before.docs.length - 1] !== pending.doc) before.docs.push(pending.doc);
      // the state that was current freezes into the "before" side the
      // moment the instance stops pointing at its Map
      this.defsStates.push({ defs: pending.pasted, docs: [doc] });
      // a bound keeps the bookkeeping finite; past it, an undo deeper than
      // the oldest kept state leaves the current definitions in place
      while (this.defsStates.length > 8) this.defsStates.shift();
      this.definitions = pending.pasted;
      return;
    }
    // selection-only and other document-preserving updates cost nothing
    if (doc === prevDoc) return;
    if (this.defsStates.length === 0) {
      this.defsStates.push({ defs: this.definitions, docs: [] });
    }
    const current = this.defsStates[this.defsStates.length - 1];
    // the previous document carried the current definitions
    const seen = current.docs;
    if (seen[seen.length - 1] !== prevDoc) {
      seen.push(prevDoc);
      if (seen.length > 40) seen.splice(1, 1);
    }
    // typing never changes the definitions — only going back does
    if (!undoneOrRedone) return;
    for (let i = this.defsStates.length - 2; i >= 0; i--) {
      const state = this.defsStates[i];
      if (!state.docs.some((d) => d === doc || d.eq(doc))) continue;
      // undone or redone back into that state's branch
      this.defsStates.splice(i, 1);
      this.defsStates.push(state);
      this.definitions = state.defs;
      return;
    }
  };

  // #49: the main.ts-side landing for a carved-out front-matter block (the
  // visual editor never owns the block, see frontmatter.ts). R1: the sink
  // returns false to REFUSE the block (a front-matter already exists on the
  // document) — the caller then pastes through the stock path instead of
  // silently replacing unundoable file-level state. #83: a blank-lined
  // block arrives with fm=null and the prefix in the second argument.
  private frontMatterSink: ((fm: string | null, prefix: string | null) => boolean) | null = null;

  /**
   * #49: when `md` leads with a valid front-matter block and the document is
   * empty (the "paste a whole document into a fresh editor" case), adopt the
   * block as the document's front-matter and insert only the body (a second
   * FM-looking block in the body stays body content). Returns false when
   * nothing was carved — the caller proceeds with the stock path. #83: a
   * closed block with blank lines inside is adopted as the unparsed prefix
   * the same way (its body is still just the body).
   */
  private carvePastedFrontMatter(md: string): boolean {
    if (!this.frontMatterSink) return false;
    // R4: the emptiness probe is the cheap gate (and the rich-paste path of
    // R2 calls this on every paste) — run it before the split
    let empty = false;
    this.crepe?.editor.action((ctx) => {
      // "empty" = nothing but empty paragraphs — an image-only document is
      // content, pasting over it must not adopt a front-matter block
      empty = true;
      ctx.get(editorViewCtx).state.doc.forEach((node) => {
        if (node.type.name !== 'paragraph' || node.childCount > 0) empty = false;
      });
    });
    if (!empty) return false;
    const { frontMatter: fm, unparsedPrefix: prefix, body } = splitFrontMatter(md);
    if (fm === null && prefix === null) return false;
    if (!this.frontMatterSink(fm, prefix)) return false;
    // the body goes down the plain insert path (no re-carve: the paste's
    // first block already became the document's front-matter)
    captureDefinitions(body, this.definitions, false);
    if (body && this.crepe) visualInsertMarkdown(this.crepe, body);
    // an FM-only paste leaves the model untouched, so no markdownUpdated
    // fires — but the document (as a file) just changed; same reasoning as
    // the definitions capture above
    this.onChange?.();
    return true;
  }

  constructor() {
    // Block moving left the core (#15): Crepe re-creates the handle widget
    // on every full document replace (file open), re-arming draggable=true
    // on a fresh element — a per-element strip cannot survive that. One
    // capture-phase listener kills every drag session the handle starts,
    // no matter how often the widget is rebuilt. The grip icon is hidden
    // via CSS for the same reason (styles.css).
    //
    // stopPropagation matters as much as preventDefault: plugin-block binds
    // its own dragstart on the element, which sets view.dragging — and a
    // canceled session never receives the dragend that clears it, leaving
    // stale state for the next (legitimate) drop to trip over.
    document.addEventListener(
      'dragstart',
      (e) => {
        if (e.target instanceof Element && e.target.closest('.milkdown-block-handle')) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      true,
    );

    // #45: Crepe's drop-indicator plugin (prosemirror-drop-indicator) owns a
    // handleDrop prop that intercepts EVERY drop — its getTarget only knows
    // top-level block seams, so a text selection dragged into the middle of
    // another paragraph lands on the nearest seam (the word jumps out into
    // its own paragraph while the text reads unchanged — the move looks like
    // a no-op), and its `return true` swallows the event before
    // prosemirror-view's own text-drop path can run. Same-paragraph drops
    // work, which is why the defect hid behind the #15 block-handle removal.
    //
    // Fix: for selection drags (view.dragging set without a node — block
    // drags and external drops don't match) run prosemirror-view's stock
    // drop logic ourselves and stop the event in the capture phase, so the
    // indicator's prop never sees it. dropPoint comes from
    // prosemirror-transform's public API; everything else mirrors
    // handleDrop's stock tail (transformPasted → deleteSelection for moves →
    // replaceRange at the mapped pos → selection at the insert end).
    document.addEventListener(
      'drop',
      (e) => {
        const view = this.pmView;
        if (!view || this.readonly || !(e instanceof DragEvent)) return;
        if (!(e.target instanceof Element) || !view.dom.contains(e.target)) return;
        // kit's view typings omit `node` (the block-handle drag marker) —
        // narrow locally; we only need its truthiness
        const dragging = view.dragging as {
          slice: ProseMirrorSlice;
          move: boolean;
          node?: unknown;
        } | null;
        // block-handle drags (node set) keep the indicator's block flow;
        // no dragging = external (OS files) — the app-level window drop
        // handler owns those
        if (!dragging || dragging.node) return;
        const coords = { left: e.clientX, top: e.clientY };
        const eventPos = view.posAtCoords(coords);
        if (!eventPos) return;
        const $mouse = view.state.doc.resolve(eventPos.pos);
        let slice = dragging.slice;
        view.someProp('transformPasted', (f) => {
          slice = f(slice, view, false);
        });
        if (!slice) return;
        // stock dragMoves: on Windows/Linux Ctrl means copy, on Mac Alt
        const isMac = /Mac/.test(navigator.userAgent);
        const move = !e[isMac ? 'altKey' : 'ctrlKey'];

        e.preventDefault();
        e.stopPropagation();
        const insertPos = dropPoint(view.state.doc, $mouse.pos, slice) ?? $mouse.pos;
        const tr = view.state.tr;
        if (move) tr.deleteSelection();
        const pos = tr.mapping.map(insertPos);
        const isNode =
          slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount === 1;
        const firstChild = isNode ? slice.content.firstChild : null;
        if (isNode && firstChild) tr.replaceRangeWith(pos, pos, firstChild);
        else tr.replaceRange(pos, pos, slice);
        // a drop that lands back on its own content changes nothing — the
        // event is already swallowed above, just skip the empty transaction
        if (tr.doc.eq(view.state.doc)) return;
        const $pos = tr.doc.resolve(pos);
        const after = tr.mapping.maps[tr.mapping.maps.length - 1];
        let end = pos;
        after.forEach((_from, _to, _newFrom, newTo) => {
          end = newTo;
        });
        tr.setSelection(TextSelection.between($pos, tr.doc.resolve(end)));
        view.focus();
        view.dispatch(tr.setMeta('uiEvent', 'drop'));
      },
      true,
    );
  }

  async create(
    root: HTMLElement,
    defaultValue: string,
    onChange: () => void,
    panelClipboard?: PanelClipboardActions,
    frontMatterSink?: (fm: string | null, prefix: string | null) => boolean,
  ): Promise<void> {
    this.root = root;
    this.onChange = onChange;
    // #49: pastes that lead with a front-matter block hand the block over to
    // the app's file-level bookkeeping (main.ts re-attaches it on save);
    // carried across rebuilds like panelClipboard below
    if (frontMatterSink) this.frontMatterSink = frontMatterSink;
    // re-registering on rebuild (language switch) is a no-op for the extra
    // listener: remove first, then add
    document.removeEventListener('keydown', this.escapeLinkTooltip, true);
    document.addEventListener('keydown', this.escapeLinkTooltip, true);
    // #59: same re-register pattern for the anchor click handler
    root.removeEventListener('click', this.anchorClickHandler, true);
    root.addEventListener('click', this.anchorClickHandler, true);
    // #64: footnote navigation (re-register pattern as above)
    root.removeEventListener('click', this.footnoteClickHandler, true);
    root.addEventListener('click', this.footnoteClickHandler, true);
    // #65: broken inline images must be visible, not 0×0 (capture phase —
    // resource error events don't bubble)
    root.removeEventListener('error', this.imageStatusHandler, true);
    root.removeEventListener('load', this.imageStatusHandler, true);
    root.addEventListener('error', this.imageStatusHandler, true);
    root.addEventListener('load', this.imageStatusHandler, true);
    // #55: plain-text pastes can carry definitions into the document — the
    // parse itself consumes them invisibly (remark-inline-links), so they are
    // captured from the raw clipboard text before ProseMirror handles it.
    // Pasting into a code block keeps the text verbatim — nothing to capture.
    root.removeEventListener('paste', this.pasteCaptureHandler, true);
    root.addEventListener('paste', this.pasteCaptureHandler, true);
    // carried across rebuilds (language switch re-creates the panel too)
    if (panelClipboard) this.panelClipboard = panelClipboard;
    // a rebuild (language switch) remounts everything — clean the old panel first
    this.panel?.destroy();
    // #55: the whole-document source is scanned for link reference
    // definitions before the parse consumes them (see makeLinkReferenceFix)
    this.captureDefinitions(defaultValue, true);
    this.resetDefinitionsHistory();
    const lang = getLang();
    const locale = crepeLocaleConfigs(lang);
    this.crepe = new Crepe({
      root,
      defaultValue,
      // the app-level empty-state hint replaces Crepe's block placeholder;
      // the right-click context panel (see below) replaces the auto
      // selection toolbar — a panel on every selection is noise while
      // copying text or sharing the screen (owner decision 2026-10-03)
      features: { placeholder: false, toolbar: false },
      // merged with Crepe's defaults (defaultsDeep), not replaced — see
      // the codeBlockTheme note on why the shapes must stay aligned
      featureConfigs: {
        ...locale,
        [Crepe.Feature.CodeMirror]: {
          ...locale[Crepe.Feature.CodeMirror],
          theme: codeBlockTheme,
        },
        // #68: the display-only src rewrite for both image components
        // (image-block and image-inline share the ImageBlock feature). The
        // ProseMirror model keeps the raw markdown string — this hook only
        // feeds the DOM <img>, so the serializer writes the file untouched
        [Crepe.Feature.ImageBlock]: {
          ...locale[Crepe.Feature.ImageBlock],
          proxyDomURL: displaySrc,
        },
      },
    });
    // Typora-style aliases on top of the built-in Ctrl+Alt-… keymap of
    // the commonmark preset (Ctrl+Alt+1..6/0 already work out of the box):
    // Ctrl+1..6 → heading level, Ctrl+0 → plain text — familiar muscle
    // memory for the Typora audience ProsaMD targets.
    //
    // 'Mod-Alt-с' mirrors the preset's Ctrl+Alt+C (code block) for the RU
    // layout: prosemirror-keymap matches e.key, and its physical-keyCode
    // fallback — which normally rescues letter combos on non-Latin layouts
    // (Ctrl+B/I/E, Ctrl+Shift+B) — is explicitly skipped for Ctrl+Alt on
    // Windows, because Ctrl+Alt doubles as AltGr there. Without this alias
    // the code-block hotkey is dead on the RU layout (same bug class as
    // the fixed Ctrl+O in main.ts). Digits are layout-identical; the alias
    // itself never fires on the EN layout.
    this.crepe.editor.use(
      $shortcut((ctx) => {
        const call = ctx.get(commandsCtx);
        return {
          // #85: Ctrl+Shift+1 is the app-wide TOC toggle (window handler in
          // main.ts). With Ctrl held Windows reports e.key='1', so
          // prosemirror-keymap's no-shift fallback would match the combo to
          // 'Mod-1' above and wrap the caret's block into an H1 before the
          // window listener runs. Claiming the combo here keeps the editor
          // silent; the swallowed event still bubbles to the window handler.
          'Shift-Mod-1': () => true,
          // #153: same class for Ctrl+Shift+2, the open-files panel toggle
          // (#144) — unclaimed, it fell back to 'Mod-2' and turned the
          // caret's paragraph into an H2.
          'Shift-Mod-2': () => true,
          'Mod-0': () => call.call(turnIntoTextCommand.key),
          'Mod-1': () => call.call(wrapInHeadingCommand.key, 1),
          'Mod-2': () => call.call(wrapInHeadingCommand.key, 2),
          'Mod-3': () => call.call(wrapInHeadingCommand.key, 3),
          'Mod-4': () => call.call(wrapInHeadingCommand.key, 4),
          'Mod-5': () => call.call(wrapInHeadingCommand.key, 5),
          'Mod-6': () => call.call(wrapInHeadingCommand.key, 6),
          'Mod-Alt-с': () => call.call(createCodeBlockCommand.key),
          // Typora parity: Ctrl+K toggles a link on the selection (the
          // letter-key physical-keyCode fallback covers non-Latin layouts)
          'Mod-k': () => call.call(toggleLinkCommand.key),
        };
      }),
    );
    // #84: the code-block language trigger falls back to "Text", hardcoded
    // in @milkdown/components; the patch-package patch (patches/) reads
    // `defaultLanguageText` from this slice. This config registers after
    // the Crepe constructor wired its CodeMirror feature (which rewrites
    // the slice with a fixed key set), and the $view factory captures the
    // merged object only at create() time — so the key survives. The
    // language switch rebuilds the editor through this same path.
    this.crepe.editor.config((ctx) => {
      ctx.update(codeBlockConfig.key, (prev) => ({
        ...prev,
        defaultLanguageText: editorStrings(lang).codeLanguageDefault,
      }));
    });
    // `bullet: '-'` keeps `-`-marked lists byte-identical on save (the
    // serializer default is `*`, which flips every dash marker); a sibling
    // list written with `*` still serializes as `*` — the serializer picks
    // the "other" bullet for adjacent lists so they cannot merge.
    // `rule: '-'` keeps `---` thematic breaks from turning into `***`.
    //
    // #59: heading auto-IDs follow the GitHub slug shape (lowercase,
    // punctuation dropped, whitespace → dashes, unicode letters kept), so
    // anchors typed by hand after GitHub's rendering resolve in ProsaMD too.
    // The ids live only in the model/DOM — the heading serializer never
    // writes them into the file.
    this.crepe.editor.config((ctx) => {
      ctx.update(remarkStringifyOptionsCtx, (options) => ({
        ...options,
        bullet: '-' as const,
        rule: '-' as const,
        // #53 follow-up: two-space hard breaks keep their form (the handler
        // reads the `twoSpace` prop the serializer runner put on the break
        // node; everything else degrades exactly like the stock handler).
        // Mirrors mdast-util-to-markdown's hardBreak: where an unconditional
        // eol is not allowed (setext/table cells), a break degrades to a
        // space — patternInScope inlined below.
        // #80: emphasis/strong attention handlers keep the `_` delimiter of
        // a parsed node (see makeAttentionHandler) — the pairing algorithm,
        // escaping and the degradation to the other marker all stay the
        // library's.
        handlers: {
          ...(options.handlers ?? {}),
          emphasis: emphasisAttentionHandler,
          strong: strongAttentionHandler,
          // #137: the callout marker serializes VERBATIM — the raw
          // `[!type]`+fold spelling rides in the node props and must not
          // pass through text escaping (which is what corrupted files into
          // `\[!info]` before this handler existed)
          prosaCalloutMarker(node: { calloutType?: string; fold?: string }): string {
            const type = node.calloutType ?? 'note';
            const fold = node.fold === 'minus' ? '-' : node.fold === 'plus' ? '+' : '';
            return `[!${type}]${fold}`;
          },
          // #61: the html_tag mark serializes into a custom mdast node —
          // this handler writes the original tag bytes around the phrasing
          // content (containerPhrasing keeps the library's escaping and
          // needs the caller's `info` — before/after context)
          prosaHtmlTag(
            node: { rawOpen?: string; rawClose?: string; children?: unknown[] },
            _parent: unknown,
            rawState: unknown,
            rawInfo: unknown,
          ): string {
            const state = rawState as { containerPhrasing?: (n: unknown, i: unknown) => string };
            // the escape context the content would see if the tags were
            // stock html SIBLINGS (before='>', after='<') — keeps text
            // escaping convergent with the non-whitelisted html path
            // (control review MINOR-B)
            const info = {
              ...(rawInfo as Record<string, unknown>),
              before: String(node.rawOpen ?? '').slice(-1),
              after: String(node.rawClose ?? '').charAt(0),
            };
            const inner = state.containerPhrasing?.(node, info) ?? '';
            return `${node.rawOpen ?? ''}${inner}${node.rawClose ?? ''}`;
          },
          break(node: { twoSpace?: boolean }, _parent: unknown, rawState: unknown, rawInfo: unknown): string {
            if (!node.twoSpace) return '\\\n';
            const state = rawState as {
              stack: string[];
              unsafe: { character: string; before?: string | null; after?: string | null; inConstruct?: string | string[] | null; notInConstruct?: string | string[] | null }[];
            };
            const info = rawInfo as { before: string };
            for (const pattern of state.unsafe) {
              if (
                pattern.character === '\n' &&
                !pattern.before &&
                !pattern.after &&
                patternInScope(state.stack, pattern)
              ) {
                return /[\t ]/.test(info.before) ? '' : ' ';
              }
            }
            return '  \n';
          },
        },
      }));
      ctx.update(headingIdGenerator.key, () => (node: ProseNode) =>
        node.textContent
          .trim()
          .toLowerCase()
          // GFM slug shape: drop punctuation (keep letters/digits/marks),
          // then every whitespace character becomes its own dash
          .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
          .replace(/\s/g, '-'),
      );
      // #68: durable image paste/drop. This update runs after the Crepe
      // constructor's own uploadConfig wiring (configs apply in
      // registration order), so it replaces the stock uploader, whose
      // onUpload returned a session-scoped blob: URL that then leaked into
      // saved files. Bytes go to assets/ next to the document; the node
      // gets the relative link, which proxyDomURL renders (image-assets.ts).
      // An empty array aborts cleanly — the upload plugin just drops its
      // placeholder decoration, nothing lands in the document.
      ctx.update(uploadConfig.key, (prev) => ({
        ...prev,
        uploader: async (files, schema) => {
          const images = [...files].filter((f) => f.type.startsWith('image/'));
          if (images.length === 0 || !(await ensureImageTarget())) return [];
          const type = schema.nodes['image-block'] ?? schema.nodes['image'];
          if (!type) return [];
          const nodes: ProseNode[] = [];
          for (const file of images) {
            const src = await writeImageFile(file);
            if (!src) continue; // declined/failed — skip, never a dead link
            const node = type.createAndFill({ src });
            if (node) nodes.push(node);
          }
          return nodes;
        },
      }));
    });
    this.crepe.editor.use(tableAlignmentFix);
    this.crepe.editor.use(lineBreaksFix);
    this.crepe.editor.use(hardBreakFlavorFix);
    this.crepe.editor.use(imagesFix);
    this.crepe.editor.use(emphasisMarkerFix);
    this.crepe.editor.use(emphasisIntrawordFix);
    this.crepe.editor.use(makeLinkReferenceFix(() => this.definitions));
    this.crepe.editor.use(makeDefinitionsHistory(this.definitionsHistoryUpdate));
    // #137: Obsidian callouts — nodes before create() (the schema is
    // immutable once built), the tagger BEFORE rawHtmlTagger: raw-html's
    // walk must already see `prosaCallout` as a block container to convert
    // single-html paragraphs inside a callout body (BLOCK_PARENTS there)
    this.crepe.editor.use(calloutNode);
    this.crepe.editor.use(calloutTitleNode);
    this.crepe.editor.use(calloutTagger);
    // #61: raw HTML — the mark and the block node must be registered before
    // create() (a ProseMirror schema is immutable once built), the tagger
    // before breakFlavorTagger (it pre-flavors `<br>`-converted break nodes;
    // the tagger skips nodes that already carry a flavor)
    this.crepe.editor.use(htmlKbdMark);
    this.crepe.editor.use(htmlSubMark);
    this.crepe.editor.use(htmlSupMark);
    this.crepe.editor.use(htmlBlockNode);
    this.crepe.editor.use(rawHtmlTagger);
    // the tagger's relative order to THIS list matters (both are app-level
    // $remark plugins registered after Crepe's constructor-time presets):
    // it must see break nodes with their pristine positions to detect the
    // source flavor, before anything else normalizes them (emphasis markers
    // are tagged by the stock remarkMarker inside the commonmark preset,
    // #80, which runs even earlier)
    this.crepe.editor.use(breakFlavorTagger);
    // #32: the search decorations plugin (query/active are pushed in by
    // search.ts through setSearch/setSearchActive below)
    this.crepe.editor.use($prose(() => visualSearchPlugin));
    // only real document changes count as edits: a DOM-wide mutation observer
    // would misread focus/cursor/block-handle widget mutations as edits
    this.crepe.editor.use(listener);
    // #66: a rebuild (language switch) in the reading mode stays read-only
    this.crepe.setReadonly(this.readonly);
    await this.crepe.create();
    this.lastMd = defaultValue;
    this.crepe.editor.action((ctx) => {
      this.pmView = ctx.get(editorViewCtx) as unknown as ProseMirrorView;
      ctx.get(listenerCtx).markdownUpdated(() => {
        // a user edit (typing, paste, drop) invalidates the lastMd memo —
        // setMarkdown's own replace raises applyingReplace and keeps it
        if (!this.applyingReplace) this.lastMd = null;
        onChange();
        // #65: a doc change can rebuild inline-image DOM without a fresh
        // load error event (cached failure) — resweep on every update
        this.sweepBrokenImages();
      });
    });
    // #65: catches fetch failures that already completed before this point
    // (cached failures); everything later flows through imageStatusHandler
    this.sweepBrokenImages();
    // the right-click formatting panel — the only floating panel left
    this.panel = new ContextPanel();
    this.panel.mount(this.crepe, root, this.panelClipboard ?? undefined);
  }

  // the document a rebuild (language switch) carries from the old instance
  // to the new one; null outside a rebuild
  private rebuildCarry: string | null = null;

  getMarkdown(): string {
    // mid-rebuild neither instance can answer — the old one is destroyed,
    // the new one not created yet — while observers of the unmount still
    // ask (#161 start-screen guard: an uncaught "editorView not found").
    // The carried-over document is exactly what the new instance will hold
    if (this.rebuildCarry !== null) return this.rebuildCarry;
    return this.crepe?.getMarkdown() ?? '';
  }

  /**
   * Recreate the editor with fresh feature configs. Crepe bakes its
   * configs (including the localized strings from crepe-locale) in at
   * construction, so a language switch needs a full rebuild — there is no
   * supported way to re-localize a live instance. Undo history is lost;
   * language toggles are rare enough to accept that. Content and the
   * change callback are carried over from the destroyed instance.
   */
  async rebuild(defaultValue: string): Promise<void> {
    if (!this.root) return;
    const onChange = this.onChange;
    this.rebuildCarry = defaultValue;
    try {
      await this.crepe?.destroy();
      // the memo is dead along with the instance it described
      this.lastMd = null;
      // the view is dead with the editor — the drop handler must not touch
      // a stale one before create() re-arms it (#45)
      this.pmView = null;
      // destroy unmounts the ProseMirror DOM; clear any leftovers so the
      // new instance mounts into a clean root
      this.root.replaceChildren();
      if (onChange) await this.create(this.root, defaultValue, onChange);
    } finally {
      this.rebuildCarry = null;
    }
  }

  setMarkdown(md: string): void {
    if (!this.crepe) return;
    if (md === this.lastMd) return;
    // a whole-document replacement: re-capture definitions from the new
    // source (#55) — the parse below consumes them invisibly. Not a paste:
    // the #118 bookkeeping belongs to the document that just went away
    this.captureDefinitions(md, true);
    this.resetDefinitionsHistory();
    this.applyingReplace = true;
    try {
      this.crepe.editor.action(replaceAll(md, true));
      this.lastMd = md;
    } finally {
      this.applyingReplace = false;
    }
  }

  focus(): void {
    const el = this.root?.querySelector('.ProseMirror');
    if (el instanceof HTMLElement) el.focus();
  }

  /**
   * #66: the reading mode. Crepe's own switch flips ProseMirror's `editable`
   * prop (view.setProps) and keeps its components (image/list/table/code
   * views) in sync with it. A props update is not a transaction — the
   * document, the undo history and the change listener stay untouched, so a
   * mode switch never marks the file dirty.
   */
  setReadonly(on: boolean): void {
    if (this.readonly === on) return;
    this.readonly = on;
    this.crepe?.setReadonly(on);
    this.panel?.close();
  }

  // ---------- find & replace surface for search.ts (#32) ----------
  // Thin wrappers over the plugin state; the bar keeps the query and the
  // active index, these only mirror them into the editor. No-ops before
  // the first create()/after destroy().

  /** Push a new query (active resets); recomputes decorations. */
  setSearch(query: string, caseSensitive: boolean): void {
    this.crepe?.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setMeta(visualSearchKey, { query, caseSensitive, active: -1 }));
    });
  }

  /** Match count for the query last pushed by setSearch. */
  searchMatchCount(): number {
    let count = 0;
    this.crepe?.editor.action((ctx) => {
      const s = visualSearchKey.getState(ctx.get(editorViewCtx).state);
      count = s ? s.matches.length : 0;
    });
    return count;
  }

  /** Document position where match `index` starts (-1 when out of range). */
  searchMatchFrom(index: number): number {
    let from = -1;
    this.crepe?.editor.action((ctx) => {
      const s = visualSearchKey.getState(ctx.get(editorViewCtx).state);
      const m = s?.matches[index];
      if (m) from = m.from;
    });
    return from;
  }

  /** Highlight + select + scroll to match `index` (works read-only too). */
  setSearchActive(index: number): void {
    this.crepe?.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const s = visualSearchKey.getState(view.state);
      const m = s?.matches[index];
      if (!m) return;
      view.dispatch(
        view.state.tr
          .setMeta(visualSearchKey, { active: index })
          .setSelection(TextSelection.create(view.state.doc, m.from, m.to))
          .scrollIntoView(),
      );
    });
  }

  /** Replace the match at `index` — a normal editing transaction (marks of
   * the text node at the range start carry over, undo/history as usual).
   * Returns success. */
  searchReplace(index: number, replacement: string): boolean {
    let ok = false;
    this.crepe?.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const s = visualSearchKey.getState(view.state);
      const m = s?.matches[index];
      if (!m || this.readonly) return;
      // nodeAt(m.from) is the text node the match starts in — its marks are
      // the ones the replacement must wear (resolve().marks() can go empty
      // at a node boundary and silently strip bold/italic). An empty
      // replacement is a plain delete: schema.text('') is not a node.
      const marks = view.state.doc.nodeAt(m.from)?.marks ?? [];
      let tr = view.state.tr.setMeta(visualSearchKey, { active: index });
      tr = replacement
        ? tr.replaceWith(m.from, m.to, view.state.doc.type.schema.text(replacement, marks))
        : tr.delete(m.from, m.to);
      view.dispatch(tr);
      ok = true;
    });
    return ok;
  }

  /** Replace every match in ONE transaction (one undo step). Only the
   * matched ranges change here — but a visual-mode save always reserializes
   * the document, so byte fidelity outside the replacements rides on the
   * lossless core (#33), unlike the source mode's byte-exact replace-all. */
  searchReplaceAll(replacement: string): number {
    let count = 0;
    this.crepe?.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const s = visualSearchKey.getState(view.state);
      if (!s || s.matches.length === 0 || this.readonly) return;
      // reverse document order: earlier positions stay valid as later
      // ranges are replaced first. An empty replacement deletes the range
      // (schema.text('') is not a valid node).
      let tr = view.state.tr;
      for (let i = s.matches.length - 1; i >= 0; i--) {
        const m = s.matches[i];
        const marks = tr.doc.nodeAt(m.from)?.marks ?? [];
        tr = replacement
          ? tr.replaceWith(m.from, m.to, tr.doc.type.schema.text(replacement, marks))
          : tr.delete(m.from, m.to);
      }
      count = s.matches.length;
      view.dispatch(tr);
    });
    return count;
  }

  // ---------- command surface for the menu bar (#20) ----------
  // Thin pass-throughs to ./actions so callers (menu, hotkeys) never touch
  // the crepe instance directly; no-ops before the first create().

  applyBlock(id: BlockId): void {
    if (this.crepe) applyVisualBlock(this.crepe, id);
  }

  toggleMark(id: MarkId): void {
    if (this.crepe) toggleVisualMark(this.crepe, id);
  }

  undoRedo(which: 'undo' | 'redo'): void {
    if (this.crepe) visualUndoRedo(this.crepe, which);
  }

  selectAll(): void {
    if (this.crepe) visualSelectAll(this.crepe);
  }

  selectionText(): string {
    return this.crepe ? visualSelectionText(this.crepe) : '';
  }

  /** Markdown of the selection — what "Copy" puts on the clipboard (#47). */
  selectionMarkdown(): string {
    return this.crepe ? visualSelectionMarkdown(this.crepe) : '';
  }

  deleteSelection(): void {
    if (this.crepe) visualDeleteSelection(this.crepe);
  }

  insertMarkdown(md: string): void {
    // #49: the Edit-menu/right-panel paste goes through the parser directly
    // (not the clipboard event), so the front-matter carve runs here too —
    // same semantics as a direct Ctrl+V into the empty editor
    if (!this.readonly && this.carvePastedFrontMatter(md)) return;
    // menu/right-panel paste goes through the parser directly (not the
    // clipboard event), so definitions in it are captured here too (#55) —
    // unless the insertion replaces the whole document: then the old
    // definitions must not ride along, exactly as with a paste (#118)
    if (!this.stageWholeDocReplace(md)) captureDefinitions(md, this.definitions, false);
    if (this.crepe) visualInsertMarkdown(this.crepe, md);
  }

  // ---------- line-level commands for the #35 hotkey aliases ----------

  deleteBlock(): void {
    if (this.crepe) visualDeleteBlock(this.crepe);
  }

  toggleTask(): void {
    if (this.crepe) visualToggleTask(this.crepe);
  }

  clearFormatting(): void {
    if (this.crepe) visualClearFormatting(this.crepe);
  }

  currentBlock(): BlockId | null {
    return this.crepe ? visualCurrentBlock(this.crepe) : null;
  }
}
