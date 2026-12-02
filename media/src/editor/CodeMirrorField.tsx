import { useContext, useEffect, useRef, forwardRef, useImperativeHandle } from 'react';
import { EditorSelection, EditorState, Prec } from '@codemirror/state';
import { EditorView, ViewPlugin, Decoration, DecorationSet, ViewUpdate, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { Range } from '@codemirror/state';
import { referenceTokens, setSelfReferenceDisplay, type SelfReferenceDisplay } from './referenceTokens';
import { useReferenceDisplays } from './referenceDisplays';
import {
  openReferencePopup, closeReferencePopup, referencePopupField, referenceTokenAtCaret, referenceTokenClick,
  referenceTriggerAt, selectedReferenceToken,
} from './referencePopupState';
import { useReferencePopupHost } from './contexts/ReferencePopupContext';
import { useTermPopupHost } from './contexts/TermPopupContext';
import { SelectionContext } from './contexts/SelectionContext';
import { termTokens } from './termTokens';
import { openTermPopup, selectedTermToken, termTokenAtCaret, termTokenClick } from './termPopupState';
import { findTermTokens } from './termToken';

interface Props {
  value: string;
  onChange?: (v: string) => void;
  multiline?: boolean;
  /** A text field of the content: it can hold terms where the file defines them, and shows the inline syntax. */
  bracketAutocomplete?: boolean;
  onSpecialKey?: (key: 'Enter' | 'Backspace' | 'Delete') => boolean;
  allowSelfReference?: boolean;
  /** What a `[*]` in the field shows: the figure's self-reference in its lead-in. Elsewhere `[*]` shows as an error. */
  selfReference?: SelfReferenceDisplay;
  /** Whether the site reads references from the field: `[` opens the reference popup only where it does, and a token elsewhere shows as an error. */
  readsReferences: boolean;
}

// Groups: 1 = self-ref [*], 2 = reference index [i], 3 = formula.
const SYNTAX_RE = /\[(\*)\]|\[(\d+)\]|\$([^$\n]+)\$/g;

function buildDecos(view: EditorView): DecorationSet {
  const deco: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    SYNTAX_RE.lastIndex = 0;
    const text = view.state.sliceDoc(from, to);
    let m: RegExpExecArray | null;
    while ((m = SYNTAX_RE.exec(text)) !== null) {
      const s = from + m.index;
      const e = s + m[0].length;
      deco.push(Decoration.mark({ class: m[3] !== undefined ? 'cm-yp-formula' : 'cm-yp-ref' }).range(s, e));
    }
  }
  return Decoration.set(deco, true);
}

const syntaxPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = buildDecos(view); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) this.decorations = buildDecos(update.view);
    }
  },
  { decorations: v => v.decorations },
);

const vsCodeTheme = EditorView.theme({
  '&': {
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-foreground)',
    borderRadius: '3px',
    border: '1px solid var(--vscode-input-border, transparent)',
  },
  '&.cm-focused': { outline: '1px solid var(--vscode-focusBorder)', outlineOffset: '-1px' },
  '.cm-content': {
    fontFamily: 'var(--vscode-editor-font-family)',
    fontSize: 'var(--vscode-editor-font-size)',
    padding: '4px 8px',
    caretColor: 'var(--vscode-editorCursor-foreground, var(--vscode-foreground))',
  },
  '.cm-cursorLayer': { animationName: 'none' },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--vscode-editorCursor-foreground, var(--vscode-foreground))',
    borderLeftWidth: '2px',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'var(--vscode-editor-selectionBackground)',
  },
  '.cm-selectionBackground': { background: 'var(--vscode-editor-inactiveSelectionBackground)' },
  '.cm-gutters': { display: 'none' },
  '.cm-yp-formula': { color: '#dcdcaa' },
  '.cm-yp-term':    { color: '#c8a832', cursor: 'pointer' },
  '.cm-yp-term-mark': { fontWeight: '600', fontStyle: 'italic' },
  '.cm-yp-term-empty': { opacity: '0.6' },
  '.cm-yp-term-error': {
    color: 'var(--vscode-errorForeground, #f48771)',
    textDecoration: 'wavy underline',
    textDecorationColor: 'var(--vscode-editorError-foreground, #f14c4c)',
  },
  '.cm-yp-term-active': {
    background: 'rgba(200, 168, 50, 0.2)',
    outline: '1px solid #c8a832',
    borderRadius: '2px',
  },
  '.cm-tooltip:has(> .cm-yp-term-blocked-tip)': { border: 'none', background: 'transparent' },
  '.cm-yp-ref':     { color: '#9b72d0' },
  '.cm-yp-ref-pending': { opacity: '0.6' },
  '.cm-yp-ref-error': {
    color: 'var(--vscode-errorForeground, #f48771)',
    textDecoration: 'wavy underline',
    textDecorationColor: 'var(--vscode-editorError-foreground, #f14c4c)',
  },
  '.cm-yp-ref-active': {
    background: 'var(--vscode-editor-findMatchHighlightBackground, rgba(155, 114, 208, 0.25))',
    outline: '1px solid var(--vscode-editor-findMatchBorder, #9b72d0)',
    borderRadius: '2px',
  },
  '.cm-yp-ref-ghost': {
    opacity: '0.75',
    outline: '1px dashed #9b72d0',
    borderRadius: '2px',
  },
});

/** The reference or term token the caret touches, the one before it first, for opening it with F2. */
function tokenAtCaret(state: EditorState): { kind: 'reference' | 'term'; from: number; to: number } | null {
  const reference = referenceTokenAtCaret(state);
  const term = termTokenAtCaret(state);
  const head = state.selection.main.head;
  if (reference && term) return term.to === head && reference.to !== head ? { kind: 'term', ...term } : { kind: 'reference', ...reference };
  if (term) return { kind: 'term', ...term };
  return reference ? { kind: 'reference', ...reference } : null;
}

export interface CodeMirrorFieldHandle {
  focus: () => void;
  focusAt: (target: 'start' | 'end' | number) => void;
  getContent: () => string;
  getCursor: () => { pos: number; isAtStart: boolean; isAtEnd: boolean };
}

const CodeMirrorField = forwardRef<CodeMirrorFieldHandle, Props>(function CodeMirrorField(
  { value, onChange, multiline = false, bracketAutocomplete = false, onSpecialKey, allowSelfReference = false, readsReferences, selfReference = 'none' }, ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef      = useRef<EditorView | null>(null);
  const onChangeRef  = useRef(onChange);
  onChangeRef.current = onChange;
  const onSpecialKeyRef = useRef(onSpecialKey);
  onSpecialKeyRef.current = onSpecialKey;
  const allowSelfRefRef = useRef(allowSelfReference);
  allowSelfRefRef.current = allowSelfReference;
  const referenceDisplays = useReferenceDisplays();
  const popupHost = useReferencePopupHost();
  const popupHostRef = useRef(popupHost);
  popupHostRef.current = popupHost;
  const termHost = useTermPopupHost();
  const termHostRef = useRef(termHost);
  termHostRef.current = termHost;
  const selectedId = useContext(SelectionContext)?.selectedId ?? null;

  useImperativeHandle(ref, () => ({
    focus: () => viewRef.current?.focus(),
    focusAt: (target) => {
      const view = viewRef.current; if (!view) return;
      view.focus();
      const len = view.state.doc.length;
      const pos = target === 'start' ? 0 : target === 'end' ? len : Math.max(0, Math.min(len, target));
      view.dispatch({ selection: { anchor: pos } });
    },
    getContent: () => viewRef.current?.state.doc.toString() ?? '',
    getCursor: () => {
      const view = viewRef.current;
      if (!view) return { pos: 0, isAtStart: true, isAtEnd: true };
      const pos = view.state.selection.main.head;
      const len = view.state.doc.length;
      return { pos, isAtStart: pos === 0, isAtEnd: pos === len };
    },
  }), []);

  const holdsTerms = bracketAutocomplete && (termHost?.holdsTerms ?? false);

  const openTermEditor = (view: EditorView, mode: 'create' | 'edit', from: number, to: number): boolean => {
    const host = termHostRef.current;
    if (!host) return false;
    view.dispatch({ effects: openTermPopup.of({ mode, from, to }) });
    host.open({ view, mode, from, to });
    return true;
  };
  const openTermEditorRef = useRef(openTermEditor);
  openTermEditorRef.current = openTermEditor;

  useEffect(() => {
    const openPopup = (view: EditorView, mode: 'create' | 'edit', from: number, to: number, query = ''): boolean => {
      const host = popupHostRef.current;
      if (!host) return false;
      view.dispatch({ effects: openReferencePopup.of({ mode, from, to }) });
      const canCreateTerm = mode === 'create' && from === to && holdsTerms;
      host.open({
        view, mode, from, to, query, allowSelfReference: allowSelfRefRef.current,
        ...(canCreateTerm ? {
          openTermPopup: () => {
            const session = view.state.field(referencePopupField, false);
            if (!session) return;
            view.dispatch({ effects: closeReferencePopup.of(null) });
            openTermEditorRef.current(view, 'create', session.from, session.to);
          },
        } : {}),
      });
      return true;
    };

    const triggerAt = (view: EditorView, from: number, to: number): boolean => {
      if (!popupHostRef.current) return false;
      const trigger = referenceTriggerAt(
        view.state.doc.toString(), { from, to, head: view.state.selection.main.head }, readsReferences,
      );
      return trigger ? openPopup(view, 'create', trigger.from, trigger.to, trigger.query) : false;
    };
    // Caught at keydown, before the browser types the bracket, so that the editor
    // doesn't redraw its selection, and take the focus back from the popup, after it opens.
    const referenceTrigger = [
      EditorView.domEventHandlers({
        keydown: (event, view) => {
          if (event.key !== '[' || event.ctrlKey || event.metaKey || event.isComposing) return false;
          const { from, to } = view.state.selection.main;
          if (!triggerAt(view, from, to)) return false;
          event.preventDefault();
          return true;
        },
      }),
      EditorView.inputHandler.of((view, from, to, insert) => insert === '[' && triggerAt(view, from, to)),
    ];

    const tokenKeymap = Prec.highest(keymap.of([
      {
        key: 'F2',
        run: (view) => {
          const token = tokenAtCaret(view.state);
          if (!token) return false;
          return token.kind === 'term' ? openTermEditorRef.current(view, 'edit', token.from, token.to) : openPopup(view, 'edit', token.from, token.to);
        },
      },
      {
        key: 'Enter',
        run: (view) => {
          const term = selectedTermToken(view.state);
          if (term) return openTermEditorRef.current(view, 'edit', term.from, term.to);
          const token = selectedReferenceToken(view.state);
          return token ? openPopup(view, 'edit', token.from, token.to) : false;
        },
      },
    ]));

    const specialKeymap = Prec.highest(keymap.of([
      { key: 'Enter',     run: () => onSpecialKeyRef.current?.('Enter')     ?? false },
      { key: 'Backspace', run: () => onSpecialKeyRef.current?.('Backspace') ?? false },
      { key: 'Delete',    run: () => onSpecialKeyRef.current?.('Delete')    ?? false },
    ]));

    const view = new EditorView({
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          tokenKeymap,
          specialKeymap,
          referenceTrigger,
          keymap.of([...defaultKeymap, ...historyKeymap]),
          vsCodeTheme,
          referenceTokens({ displays: referenceDisplays, readsReferences, selfReference }),
          referenceTokenClick.of((view, from, to) => { openPopup(view, 'edit', from, to); }),
          termTokens({
            holdsTerms,
            fileTermNames: () => termHostRef.current?.fileTermNames() ?? [],
            ownTermIds: () => termHostRef.current?.ownTermIds() ?? new Set<string>(),
            guard: {
              referencedElsewhere: (termId) => termHostRef.current?.referencedElsewhere(termId),
              showReferences: (view, from, to) => { openTermEditorRef.current(view, 'edit', from, to); },
            },
          }),
          termTokenClick.of((view, from, to) => { openTermEditorRef.current(view, 'edit', from, to); }),
          ...(bracketAutocomplete ? [syntaxPlugin] : []),
          EditorView.lineWrapping,
          ...(multiline ? [] : [
            EditorState.transactionFilter.of(tr => tr.newDoc.lines > 1 ? [] : tr),
          ]),
          EditorView.updateListener.of(update => {
            if (update.docChanged) onChangeRef.current?.(update.state.doc.toString());
          }),
        ],
      }),
      parent: containerRef.current!,
    });
    viewRef.current = view;
    const unregister = termHostRef.current?.registerField(view);

    return () => {
      unregister?.();
      view.destroy();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setSelfReferenceDisplay.of(selfReference) });
  }, [selfReference]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (view.state.doc.toString() !== value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !selectedId) return;
    const token = findTermTokens(view.state.doc.toString()).find((t) => t.term?.id === selectedId);
    if (!token) return;
    const frame = requestAnimationFrame(() => {
      if (!view.dom.isConnected) return;
      view.focus();
      view.dispatch({ selection: EditorSelection.range(token.from, token.to), effects: EditorView.scrollIntoView(token.from, { y: 'center' }) });
      openTermEditorRef.current(view, 'edit', token.from, token.to);
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedId]);

  return <div ref={containerRef} className="cm-field" />;
});

export default CodeMirrorField;
