import { KeyboardEvent, ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ContentTerm, GetTermPopupDataResponse } from '../shared/types';
import { deriveSlugFromCanonical } from '../shared/slug';
import type { TermPopupFocus, TermPopupRequest } from './contexts/TermPopupContext';
import { useReferencePopupPlacement, type PopupAnchor } from './hooks/useReferencePopupPlacement';
import {
  addCase, addVariant, freeCaseKeys, removeCase, removeVariant, setCase, setDefaultVariant, setSynonym, setVariantWord,
  termDeletionBlock, termForm, termFormProblems, termFormWarnings, termFromForm, variantKeys, variantRemovalBlock, variantUses, type TermForm,
} from './termPopupModel';
import { cancelTermSpec, confirmTermSpec, removeTermSpec, termPopupField } from './termPopupState';
import { findTermTokens } from './termToken';

const POPUP_WIDTH = 520;

const TERM_ANCHOR: PopupAnchor = {
  selector: '.cm-yp-term-active',
  session: (state) => state.field(termPopupField, false) ?? null,
};

interface Props {
  request: TermPopupRequest;
  data: GetTermPopupDataResponse | null;
  dataError: string | null;
  fileTermNames: () => string[];
  onClose: () => void;
}

const references = (n: number): string => `${n} ${n === 1 ? 'reference' : 'references'}`;

/**
 * The form the popup opens with. Asked to add a form, it opens the variant and
 * gives it a row for the case, or finds the row the variant already has for it.
 */
function startingForm(term: ContentTerm | undefined, focus: TermPopupFocus | undefined): { form: TermForm; open: ReadonlySet<string>; caseId?: string } {
  const form = termForm(term);
  const row = focus ? form.rows.find((r) => r.loadedKey === focus.variant) : undefined;
  if (!focus || !row) return { form, open: new Set() };
  const existing = row.cases.find((c) => c.key === focus.caseKey);
  if (existing) return { form, open: new Set([row.id]), caseId: existing.id };
  const added = addCase(form, row.id, focus.caseKey);
  const cases = added.rows.find((r) => r.id === row.id)!.cases;
  return { form: added, open: new Set([row.id]), caseId: cases[cases.length - 1].id };
}

/** The display a term gets while the author hasn't written one: its word, set in bold italic. */
const displayFor = (word: string): string => (word ? `[${word}]` : '');

export default function TermPopup({ request, data, dataError, fileTermNames, onClose }: Props) {
  const { view } = request;
  const editing = request.mode === 'edit';
  const popupRef = useRef<HTMLDivElement>(null);
  const focusRef = useRef<HTMLInputElement>(null);
  const [original] = useState(() => (editing ? findTermTokens(view.state.sliceDoc(request.from, request.to))[0]?.term : undefined));
  const damaged = editing && !original;
  const [start] = useState(() => startingForm(original, request.focus));
  const [form, setForm] = useState<TermForm>(start.form);
  const [open, setOpen] = useState<ReadonlySet<string>>(start.open);
  const [otherNames] = useState<ReadonlySet<string>>(() => {
    const names = fileTermNames();
    const own = original ? names.indexOf(original.name) : -1;
    return new Set(names.filter((_, i) => i !== own));
  });

  const cases = useMemo(() => data?.cases ?? [], [data]);
  const counts = original ? data?.references[original.id] : undefined;
  const problems = useMemo(() => termFormProblems(form, { otherNames, cases }), [form, otherNames, cases]);
  const keys = variantKeys(form);

  useLayoutEffect(() => {
    const caseBase = start.caseId ? popupRef.current?.querySelector<HTMLInputElement>(`[data-case-row="${start.caseId}"] input[aria-label="Base"]`) : null;
    (caseBase ?? focusRef.current)?.focus();
  }, []);

  const finish = (spec: Parameters<typeof view.dispatch>[0]) => {
    if (view.dom.isConnected) {
      view.dispatch(spec);
      view.focus();
    }
    onClose();
  };
  const cancel = () => finish(cancelTermSpec());
  const confirm = () => {
    if (problems.length > 0) return;
    const term = termFromForm(form);
    if (original && JSON.stringify(term) === JSON.stringify(original)) finish(cancelTermSpec());
    else finish(confirmTermSpec(view.state, term));
  };
  const deletion = termDeletionBlock(counts);
  const remove = () => { if (!deletion) finish(removeTermSpec(view.state)); };

  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (popupRef.current?.contains(event.target as Node)) return;
      cancel();
    };
    document.addEventListener('mousedown', onMouseDown, true);
    return () => document.removeEventListener('mousedown', onMouseDown, true);
  });

  const placement = useReferencePopupPlacement(popupRef, view, POPUP_WIDTH, cancel, TERM_ANCHOR);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented) return;
    if (e.key === 'Escape') { e.preventDefault(); cancel(); return; }
    if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type === 'text') {
      e.preventDefault();
      confirm();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusable = [...(popupRef.current?.querySelectorAll<HTMLElement>('input, select, button:not(:disabled)') ?? [])];
    if (focusable.length === 0) return;
    const at = focusable.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey ? (at <= 0 ? focusable.length - 1 : at - 1) : (at === focusable.length - 1 ? 0 : at + 1);
    e.preventDefault();
    focusable[next].focus();
  };

  const toggle = (id: string) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const changeWord = (id: string, word: string) => setForm((f) => {
    const row = f.rows.find((r) => r.id === id);
    const followsDisplay = id === f.defaultRow && (f.display === '' || f.display === displayFor(row?.canonical ?? ''));
    const next = setVariantWord(f, id, word);
    return followsDisplay ? { ...next, display: displayFor(word) } : next;
  });

  const style = placement
    ? { top: placement.top, left: placement.left, width: POPUP_WIDTH, maxHeight: placement.maxHeight, maxWidth: placement.maxWidth }
    : { top: 0, left: 0, width: POPUP_WIDTH, opacity: 0 };

  let body: ReactNode;
  if (damaged) {
    body = <>
      <div className="ref-popup-message ref-popup-problem">This term is damaged and can&apos;t be read.</div>
      <div className="ref-popup-footer">
        <span>Esc</span>
        <button className="ref-popup-btn" onClick={() => finish(removeTermSpec(view.state))}>Remove</button>
      </div>
    </>;
  } else {
    const defaultWord = form.rows.find((row) => row.id === form.defaultRow)?.canonical ?? '';
    body = <>
      <div className="ref-popup-heading">{editing ? 'Term' : 'New term'}</div>
      <div className="term-popup-fields">
        <label className="term-popup-label" htmlFor="term-popup-key">Key</label>
        <input id="term-popup-key" ref={focusRef} type="text" className="ref-popup-input term-popup-input" value={form.name}
          placeholder="English, what references find it by" spellCheck={false}
          onChange={(e) => { const name = e.target.value; setForm((f) => ({ ...f, name })); }} />
        <label className="term-popup-label" htmlFor="term-popup-display">Display</label>
        <input id="term-popup-display" type="text" className="ref-popup-input term-popup-input" value={form.display}
          placeholder="The words at the term, [...] around the bold part"
          onChange={(e) => { const display = e.target.value; setForm((f) => ({ ...f, display })); }} />
        <label className="term-popup-label" htmlFor="term-popup-slug">Slug</label>
        <input id="term-popup-slug" type="text" className="ref-popup-input term-popup-input" value={form.slug}
          placeholder={deriveSlugFromCanonical(defaultWord) || 'the anchor on the page'} spellCheck={false}
          onChange={(e) => { const slug = e.target.value; setForm((f) => ({ ...f, slug })); }} />
      </div>
      <div className="ref-popup-heading term-popup-variants-heading">
        <span>Variants</span>
        <span className="term-popup-columns"><span>glossary</span><span>default</span></span>
      </div>
      <div className="term-popup-variants">
        {form.rows.map((row, i) => {
          const isDefault = row.id === form.defaultRow;
          const expanded = open.has(row.id);
          const blocked = variantRemovalBlock(form, row, counts);
          const uses = variantUses(row, counts);
          const free = freeCaseKeys(row, cases);
          return (
            <div key={row.id} className="term-popup-variant">
              <div className="term-popup-variant-line">
                <button className="ref-popup-icon-btn term-popup-toggle" title={expanded ? 'Hide the cases' : 'Show the cases'}
                  aria-expanded={expanded} onClick={() => toggle(row.id)}>{expanded ? '▾' : '▸'}</button>
                <input type="text" className="ref-popup-input term-popup-input term-popup-word" value={row.canonical}
                  placeholder={isDefault ? 'The term\'s word' : 'Another word for the term'} aria-label={`Variant ${i + 1}`}
                  onChange={(e) => changeWord(row.id, e.target.value)} />
                <span className="ref-popup-dim term-popup-key" title="The key references name this variant by">{keys[i]}</span>
                <input type="checkbox" className="term-popup-check" checked={row.synonym} disabled={isDefault}
                  title={isDefault ? 'The default word is the glossary\'s headword' : 'Listed in the glossary as a synonym'}
                  aria-label="Listed in the glossary" onChange={(e) => { const on = e.target.checked; setForm((f) => setSynonym(f, row.id, on)); }} />
                <input type="radio" className="term-popup-check" name="term-popup-default" checked={isDefault}
                  title="The term's canonical form" aria-label="Default"
                  onChange={() => setForm((f) => setDefaultVariant(f, row.id))} />
                <span className="ref-popup-count term-popup-cases" title="Cases">{row.cases.length === 1 ? '1 case' : `${row.cases.length} cases`}</span>
                <span className="ref-popup-count term-popup-uses" title={data ? `${references(uses)} name this variant` : 'Counting the references…'}>
                  {data && original ? uses : ''}
                </span>
                <button className="ref-popup-icon-btn ref-popup-icon-btn--next" title={blocked ?? 'Remove this variant'} disabled={blocked !== undefined}
                  onClick={() => setForm((f) => removeVariant(f, row.id))}>✕</button>
              </div>
              {expanded && (
                <div className="term-popup-cases-list">
                  {row.cases.length === 0 && <div className="ref-popup-message">No cases. A variant needs only the cases its references use.</div>}
                  {row.cases.map((c) => (
                    <div key={c.id} className="term-popup-case" data-case-row={c.id}>
                      <select className="term-popup-select" value={c.key} aria-label="Case"
                        onChange={(e) => { const key = e.target.value; setForm((f) => setCase(f, row.id, c.id, { key })); }}>
                        {[c.key, ...free].filter((key, at, all) => all.indexOf(key) === at).map((key) => (
                          <option key={key} value={key}>{cases.length > 0 && !cases.includes(key) ? `${key} (not declared)` : key}</option>
                        ))}
                      </select>
                      <input type="text" className="ref-popup-input term-popup-input" value={c.base} placeholder="base, inside the link" aria-label="Base"
                        onChange={(e) => { const base = e.target.value; setForm((f) => setCase(f, row.id, c.id, { base })); }} />
                      <input type="text" className="ref-popup-input term-popup-input term-popup-suffix" value={c.suffix} placeholder="suffix" aria-label="Suffix"
                        onChange={(e) => { const suffix = e.target.value; setForm((f) => setCase(f, row.id, c.id, { suffix })); }} />
                      <button className="ref-popup-icon-btn ref-popup-icon-btn--next" title="Remove this case"
                        onClick={() => setForm((f) => removeCase(f, row.id, c.id))}>✕</button>
                    </div>
                  ))}
                  {free.length > 0 && (
                    <button className="ref-popup-link-btn" onClick={() => setForm((f) => addCase(f, row.id, free[0]))}>+ Add case</button>
                  )}
                  {free.length === 0 && cases.length === 0 && data && (
                    <div className="ref-popup-message">The editor couldn&apos;t read the locale&apos;s case keys from the label registry.</div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        <button className="ref-popup-link-btn" onClick={() => {
          const added = addVariant(form);
          setForm(added.form);
          setOpen((current) => new Set(current).add(added.id));
        }}>+ Add variant</button>
      </div>
      {original && (
        <div className="ref-popup-message">
          {dataError ? `The editor could not count the references: ${dataError}`
            : !data ? 'Counting the references…'
            : counts === undefined ? 'No saved references name this term yet.'
            : `${references(counts.total)} in the loaded content name this term${counts.otherFiles > 0 ? `, ${counts.otherFiles} of them from other files` : ''}.`}
        </div>
      )}
      {original && counts && counts.fromOtherFiles.length > 0 && (
        <ul className="term-popup-files" aria-label="Files that reference this term">
          {counts.fromOtherFiles.map((entry) => <li key={entry.file}>{entry.file}: {references(entry.references)}</li>)}
        </ul>
      )}
      {termFormWarnings(form, original?.name, counts).map((warning) => (
        <div key={warning} className="ref-popup-message ref-popup-warning">{warning}</div>
      ))}
      {problems.length > 0 && <div className="ref-popup-message ref-popup-problem">! {problems[0]}</div>}
      <div className="ref-popup-footer">
        <span>{editing ? 'Enter apply · Esc' : 'Enter insert · Esc'}</span>
        <span className="ref-popup-actions">
          {editing && <button className="ref-popup-btn" disabled={deletion !== undefined} title={deletion} onClick={remove}>Delete term</button>}
          <button className="ref-popup-btn ref-popup-btn--primary" disabled={problems.length > 0} onClick={confirm}>{editing ? 'Apply' : 'Insert'}</button>
        </span>
      </div>
    </>;
  }

  return (
    <div ref={popupRef} className={`ref-popup term-popup${placement ? ` ref-popup--${placement.side}` : ''}`} style={style} onKeyDown={onKey}>
      {body}
    </div>
  );
}
