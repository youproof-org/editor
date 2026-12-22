import { KeyboardEvent, ReactNode, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { capitalizeSegments } from '@youproof.org/display-templates';
import Badge from './Badge';
import { encodeReferenceToken, findReferenceTokens } from '../shared/referenceToken';
import type { ContentTargetObject, ReferenceChoices, ReferenceTargetChoice, ReferenceTokenSegment } from '../shared/types';
import type { ReferencePopupRequest } from './contexts/ReferencePopupContext';
import { useTargetSelectionContext } from './contexts/TargetSelectionContext';
import { useTermFormHost } from './contexts/TermFormContext';
import { useReferenceDisplays } from './referenceDisplays';
import {
  addTermFormRequest, buildReferenceItem, candidateTemplates, canReorder, choicesByPath, draftFromItem, draftProblem, draftTarget,
  draftTerm, draftVariant, filterTemplates, initialTermTemplate, kindsKey, leavesItemUnchanged, orderedTargets, searchReferenceTargets,
  targetGroups, termTemplateRows, textFromSegments, textModeProblem, variantKey,
  type DraftTarget, type ReferenceDraft, type SearchHit, type TermTemplateRow,
} from './referencePopupModel';
import { nearestScrollTop } from './referencePopupPlacement';
import {
  cancelReferenceSpec, confirmReferenceSpec, confirmSelfReferenceSpec, previewReference, probePlacement, removeReferenceSpec,
  secondBracketAction,
} from './referencePopupState';
import { useReferencePopupPlacement } from './hooks/useReferencePopupPlacement';

export const REFERENCE_POPUP_SELECTOR = 'reference-popup';
const REFERENCE_TARGET_KINDS = ['chapter', 'section', 'article', 'newsletter', 'page', 'landing', 'definition', 'theorem', 'proof', 'remark', 'claim', 'term'];
const POPUP_WIDTH = 480;

interface Props {
  request: ReferencePopupRequest;
  /** The panel's content object, which a term it defines is saved with. */
  panelId: string;
  choices: ReferenceChoices | null;
  choicesError: string | null;
  onClose: () => void;
}

const payloadOf = (item: unknown): string => encodeReferenceToken(item).slice(2, -1);

type Shown = { state: 'pending' } | { state: 'error'; reason: string } | { state: 'rendered'; segments: ReferenceTokenSegment[] };

function Rendered({ shown, fallback }: { shown: Shown; fallback?: string }) {
  if (shown.state === 'pending') return <span className="ref-popup-rendered ref-popup-rendered--pending">{fallback ?? '…'}</span>;
  if (shown.state === 'error') return <span className="ref-popup-rendered ref-popup-rendered--error" data-tip={shown.reason}>{shown.reason}</span>;
  return (
    <span className="ref-popup-rendered">
      {shown.segments.map((segment, i) => (segment.kind === 'link'
        ? <span key={i} className="ref-popup-link" data-tip={segment.target}>[{segment.text}]</span>
        : <span key={i}>{segment.text}</span>))}
    </span>
  );
}

function TargetLine({ target, choice }: { target: DraftTarget; choice: ReferenceTargetChoice | undefined }) {
  if (!choice) {
    return (
      <span className="ref-popup-target">
        <Badge type={target.kind === 'external' ? 'external' : 'section'} />
        <span className="ref-popup-target-label">{target.path}</span>
        {target.kind !== 'external' && <span className="ref-popup-dim">the editor doesn&apos;t load this, so it can&apos;t check it</span>}
      </span>
    );
  }
  return (
    <span className="ref-popup-target">
      <Badge type={choice.kind} />
      <span className="ref-popup-target-label">{choice.kind === 'claim' && choice.owner ? `${choice.owner} ${choice.label}` : choice.label}</span>
      {choice.title && <span className="ref-popup-dim">{choice.title}</span>}
      {choice.kind !== 'claim' && choice.owner && <span className="ref-popup-dim">· {choice.owner}</span>}
      {choice.problem && <span className="ref-popup-warning" data-tip={choice.problem}>!</span>}
    </span>
  );
}

function HitRow({ hit, selected, onPick, rowRef }: { hit: SearchHit; selected: boolean; onPick: () => void; rowRef?: React.Ref<HTMLDivElement> }) {
  let body: ReactNode;
  if (hit.kind === 'self') body = <><span className="ref-popup-link">[*]</span><span className="ref-popup-dim">the figure itself</span></>;
  else if (hit.kind === 'url') body = <><Badge type="external" /><span className="ref-popup-target-label">{hit.url}</span><span className="ref-popup-dim">a link with text you write</span></>;
  else if (hit.kind === 'path') body = <><span className="ref-popup-target-label">{hit.path}</span><span className="ref-popup-dim">the editor doesn&apos;t load this {hit.targetKind}, so it can&apos;t check it</span></>;
  else if (hit.kind === 'term') {
    body = <>
      <Badge type="term" />
      <span className="ref-popup-target-label">{hit.variant.canonical}</span>
      <span className="ref-popup-dim">
        {hit.variant.key !== hit.target.defaultVariant ? hit.target.label : ''}
        {hit.target.owner ? `${hit.variant.key !== hit.target.defaultVariant ? ' · ' : ''}${hit.target.owner}` : ''}
      </span>
      {hit.variant.uses > 0 && <span className="ref-popup-count">{hit.variant.uses}</span>}
    </>;
  } else body = <TargetLine target={{ path: hit.target.path, kind: hit.target.kind }} choice={hit.target} />;
  return (
    <div ref={rowRef} className={`ref-popup-row${selected ? ' ref-popup-row--selected' : ''}`}
      onMouseDown={(e) => { e.preventDefault(); onPick(); }}>
      {body}
    </div>
  );
}

const hitGroup = (hit: SearchHit): string => (hit.kind === 'term' ? 'Terms' : hit.kind === 'target' ? 'Numbered' : '');

export default function ReferencePopup({ request, panelId, choices, choicesError, onClose }: Props) {
  const { view } = request;
  const displays = useReferenceDisplays();
  const selection = useTargetSelectionContext();
  const termForms = useTermFormHost();
  const popupRef = useRef<HTMLDivElement>(null);
  const selectedRowRef = useRef<HTMLDivElement>(null);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [query, setQuery] = useState(request.query);
  const [hitIndex, setHitIndex] = useState(0);
  const [draft, setDraft] = useState<ReferenceDraft | null>(null);
  const [filter, setFilter] = useState('');
  const [picking, setPicking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ replace?: string } | null>(null);
  const [damaged, setDamaged] = useState<string | null>(null);
  const pickingRef = useRef(false);
  pickingRef.current = picking;
  const editing = request.mode === 'edit';
  const [original] = useState(() => (editing ? findReferenceTokens(view.state.sliceDoc(request.from, request.to))[0] : undefined));

  const templates = choices?.templates ?? [];
  const byPath = useMemo(() => (choices ? choicesByPath(choices) : new Map<string, ReferenceTargetChoice>()), [choices]);
  const hits = useMemo(() => (choices ? searchReferenceTargets(choices, query, { allowSelfReference: request.allowSelfReference && !adding }) : []),
    [choices, query, request.allowSelfReference, adding]);
  const selectedText = request.from < request.to ? view.state.sliceDoc(request.from, request.to) : '';
  const [sentenceStart] = useState(() => probePlacement(view.state.doc.toString(), request.from, request.to)?.sentenceStart ?? false);

  const focusRef = useRef<HTMLInputElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const cancelPickRef = useRef<HTMLButtonElement>(null);
  const screen = damaged ? 'damaged' : picking ? 'picking' : !draft || adding ? 'search' : draft.mode;
  useLayoutEffect(() => { (focusRef.current ?? removeRef.current ?? cancelPickRef.current)?.focus(); }, [screen]);
  useEffect(() => displays?.subscribe(rerender), [displays]);
  useEffect(() => { setHitIndex(0); }, [query]);

  const shownFor = (item: unknown): Shown => {
    const display = displays?.get(payloadOf(item));
    if (!display) return { state: 'pending' };
    if (display.error !== undefined) return { state: 'error', reason: display.error };
    return { state: 'rendered', segments: sentenceStart ? capitalizeSegments(display.segments) : display.segments };
  };

  const startedEdit = useRef(false);
  useEffect(() => {
    if (!editing || !choices || choices.error || startedEdit.current) return;
    startedEdit.current = true;
    const edited = original?.item !== undefined ? draftFromItem(original.item, byPath) : undefined;
    if (edited) setDraft(edited);
    else setDamaged(original?.item === undefined ? 'This reference is damaged and can\'t be read.' : 'This reference is not one the popup can edit.');
  }, [choices]);

  const finish = (spec: Parameters<typeof view.dispatch>[0]) => {
    if (pickingRef.current) selection.onEndSelectTarget(null);
    if (view.dom.isConnected) {
      view.dispatch(spec);
      view.focus();
    }
    onClose();
  };
  const cancel = () => finish(cancelReferenceSpec());
  const confirmItem = (item: unknown) => finish(confirmReferenceSpec(view.state, item));

  const problem = draft ? draftProblem(draft, templates, byPath) : undefined;
  const item = draft && !problem ? buildReferenceItem(draft, templates) : null;
  const itemPayload = item ? payloadOf(item) : null;
  useEffect(() => {
    if (itemPayload && view.dom.isConnected) view.dispatch({ effects: previewReference.of(itemPayload) });
  }, [itemPayload]);

  const startDisplay = (targets: DraftTarget[], variant?: string) => {
    setFilter('');
    setNotice(null);
    const term = draftTerm({ mode: 'template', variant, text: '', targets }, byPath);
    const display = term
      ? term.variant && initialTermTemplate(termTemplateRows(templates, targets[0], term.variant))
      : candidateTemplates(templates, targets)[0]?.name;
    setDraft(display
      ? { mode: 'template', display, ...(variant !== undefined ? { variant } : {}), text: '', targets }
      : { mode: 'text', text: selectedText || (term?.variant?.canonical ?? ''), ...(variant !== undefined ? { variant } : {}), targets });
  };

  const addTarget = (target: DraftTarget, variant?: string) => {
    const replace = adding?.replace;
    setDraft((d) => {
      if (!d) return d;
      const at = replace ? d.targets.findIndex((t) => t.path === replace) : -1;
      const rest = d.targets.filter((t) => t.path !== replace && t.path !== target.path);
      const targets = at >= 0 ? [...rest.slice(0, at), target, ...rest.slice(at)] : [...rest, target];
      const { variant: _replaced, ...kept } = d;
      return { ...kept, ...(variant !== undefined ? { variant } : {}), targets };
    });
    setAdding(null);
    setQuery('');
    setNotice(null);
  };

  const removeTarget = (path: string) => {
    const targets = draft ? draft.targets.filter((t) => t.path !== path) : [];
    if (targets.length === 0 && !editing) {
      setDraft(null);
      view.dispatch({ effects: previewReference.of(null) });
      return;
    }
    setDraft((d) => (d ? { ...d, targets } : d));
  };

  const moveTarget = (path: string, step: number) => setDraft((d) => {
    if (!d) return d;
    const at = d.targets.findIndex((t) => t.path === path);
    const to = at + step;
    if (at < 0 || to < 0 || to >= d.targets.length) return d;
    const targets = [...d.targets];
    [targets[at], targets[to]] = [targets[to], targets[at]];
    return { ...d, targets };
  });

  const chooseHit = (hit: SearchHit | undefined) => {
    if (!hit) return;
    if (adding) {
      if (hit.kind === 'term') addTarget(draftTarget(hit.target.path, byPath), variantKey(hit.target, hit.variant.key));
      else if (hit.kind === 'target') addTarget(draftTarget(hit.target.path, byPath));
      else if (hit.kind === 'url') addTarget({ path: hit.url, kind: 'external' });
      else if (hit.kind === 'path') addTarget(draftTarget(hit.path, byPath));
      return;
    }
    if (hit.kind === 'self') finish(confirmSelfReferenceSpec(view.state));
    else if (hit.kind === 'term') startDisplay([draftTarget(hit.target.path, byPath)], variantKey(hit.target, hit.variant.key));
    else if (hit.kind === 'url') startDisplay([{ path: hit.url, kind: 'external' }]);
    else if (hit.kind === 'path') startDisplay([draftTarget(hit.path, byPath)]);
    else startDisplay([draftTarget(hit.target.path, byPath)]);
  };

  const picked = (result: ContentTargetObject | null) => {
    setPicking(false);
    if (!result) return;
    if (!result.path) {
      setNotice(`${result.label} can't be a reference target: a remark that nothing lists has no address, and the site doesn't number a claim inside a subsection or a details block.`);
      return;
    }
    const target = draftTarget(result.path, byPath);
    if (adding) addTarget(target);
    else startDisplay([target]);
  };
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  useEffect(() => selection.onTargetSelected(REFERENCE_POPUP_SELECTOR, (result) => pickedRef.current(result)), []);
  useEffect(() => () => { if (pickingRef.current) selection.onEndSelectTarget(null); }, []);

  const pickInSidebar = () => {
    setPicking(true);
    setNotice(null);
    // The kinds the host offers this panel, which a page narrows to pages.
    const offered = choices && !choices.error ? [...new Set(choices.targets.map((target) => target.kind))] : REFERENCE_TARGET_KINDS;
    selection.onBeginSelectTarget(REFERENCE_POPUP_SELECTOR, offered);
  };

  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (popupRef.current?.contains(event.target as Node)) return;
      cancel();
    };
    document.addEventListener('mousedown', onMouseDown, true);
    return () => document.removeEventListener('mousedown', onMouseDown, true);
  });

  const placement = useReferencePopupPlacement(popupRef, view, POPUP_WIDTH, cancel);

  const selectedKey = draft?.display ?? hitIndex;
  useLayoutEffect(() => {
    const row = selectedRowRef.current;
    if (!row) return;
    const heading = row.parentElement?.firstElementChild;
    const first = heading !== row && heading?.classList.contains('ref-popup-heading') ? heading : row;
    for (const box of [row.closest<HTMLElement>('.ref-popup-list'), popupRef.current]) {
      if (!box) continue;
      const view = box.getBoundingClientRect();
      const item = { top: first.getBoundingClientRect().top, bottom: row.getBoundingClientRect().bottom };
      const scrollTop = nearestScrollTop(box.scrollTop, item, { top: view.top + box.clientTop, bottom: view.top + box.clientTop + box.clientHeight });
      if (scrollTop !== box.scrollTop) box.scrollTop = scrollTop;
    }
  }, [selectedKey, screen, placement]);

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setHitIndex((i) => Math.min(i + 1, hits.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHitIndex((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); chooseHit(hits[hitIndex]); }
    else if (e.key === 'Tab' && !e.shiftKey && hits[hitIndex] && !adding) { e.preventDefault(); chooseHit(hits[hitIndex]); }
    else if (e.key === '[' && !adding) {
      const action = secondBracketAction(query, request.openTermPopup !== undefined);
      if (action === 'search') return;
      e.preventDefault();
      if (action === 'term-popup') {
        if (pickingRef.current) selection.onEndSelectTarget(null);
        request.openTermPopup!();
        onClose();
      }
    } else if (e.key === '*' && query === '' && request.allowSelfReference && !adding) {
      e.preventDefault();
      finish(confirmSelfReferenceSpec(view.state));
    }
  };

  const term = draft ? draftTerm(draft, byPath) : undefined;
  const termRows: TermTemplateRow[] | undefined = draft && term?.variant ? termTemplateRows(templates, draft.targets[0], term.variant) : undefined;
  const missingFor = new Map((termRows ?? []).map((row) => [row.template.name, row.missing]));
  const lacksForm = (name: string) => (missingFor.get(name) ?? []).length > 0;
  const candidates = termRows ? termRows.map((row) => row.template) : draft ? candidateTemplates(templates, draft.targets) : [];
  const firstTemplate = termRows ? initialTermTemplate(termRows) : candidates[0]?.name;
  const key = draft ? kindsKey(draft.targets.map((t) => t.kind)) : '';
  const previewOf = (name: string): Shown => (draft ? shownFor(buildReferenceItem({ ...draft, mode: 'template', display: name }, templates)) : { state: 'pending' });
  const previewText = (name: string) => {
    const shown = previewOf(name);
    return shown.state === 'rendered' ? textFromSegments(shown.segments) : undefined;
  };
  const listed = draft ? filterTemplates(candidates, filter, previewText) : [];
  const failsToRender = (name: string) => previewOf(name).state === 'error';
  const renders = (name: string) => !lacksForm(name) && !failsToRender(name);
  const selectedFails = draft?.mode === 'template' && draft.display !== undefined && failsToRender(draft.display);
  const firstRendering = selectedFails && !editing ? candidates.find((t) => renders(t.name))?.name : undefined;
  useEffect(() => {
    if (firstRendering) setDraft((d) => (d && d.mode === 'template' && d.display !== firstRendering ? { ...d, display: firstRendering } : d));
  }, [selectedFails, firstRendering]);

  const chooseTemplate = (name: string) => setDraft((d) => (d ? { ...d, mode: 'template', display: name } : d));
  const moveTemplate = (step: number) => {
    const selectable = listed.filter((t) => renders(t.name));
    if (selectable.length === 0) return;
    const at = selectable.findIndex((t) => t.name === draft?.display);
    chooseTemplate(selectable[Math.max(0, Math.min(selectable.length - 1, at + step))].name);
  };
  const chooseVariant = (key: string) => setDraft((d) => {
    if (!d || !term) return d;
    const { variant: _previous, ...rest } = d;
    const variant = variantKey(term.choice, key);
    const next: ReferenceDraft = { ...rest, ...(variant !== undefined ? { variant } : {}) };
    const chosen = draftVariant(term.choice, variant);
    if (d.mode !== 'template' || !chosen) return next;
    const rows = termTemplateRows(templates, d.targets[0], chosen);
    const keeps = rows.some((row) => row.template.name === d.display && row.missing.length === 0);
    return keeps ? next : { ...next, display: initialTermTemplate(rows) ?? d.display };
  });
  const addForm = (caseKey: string) => {
    if (!term?.variant) return;
    const { request: formRequest } = addTermFormRequest(term.choice, term.variant.key, caseKey, panelId);
    cancel();
    termForms?.addTermForm(formRequest);
  };
  const switchMode = (mode: 'template' | 'text') => setDraft((d) => {
    if (!d || d.mode === mode) return d;
    if (mode === 'template') return { ...d, mode, display: d.display ?? firstTemplate };
    const rendered = item ? displays?.get(payloadOf(item)) : undefined;
    const text = d.text || (rendered && rendered.error === undefined ? textFromSegments(rendered.segments) : '');
    return { ...d, mode, text };
  });

  const confirmDraft = () => {
    if (!item || !draft || selectedFails) return;
    if (editing && leavesItemUnchanged(original?.item, draft, templates)) finish(cancelReferenceSpec());
    else confirmItem(item);
  };
  const remove = () => finish(removeReferenceSpec(view.state));
  const onDisplayKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    else if (e.key === 'Enter') { e.preventDefault(); confirmDraft(); }
    else if (draft?.mode === 'template' && e.key === 'ArrowDown') { e.preventDefault(); moveTemplate(1); }
    else if (draft?.mode === 'template' && e.key === 'ArrowUp') { e.preventDefault(); moveTemplate(-1); }
  };

  const trapTab = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented) return;
    if (e.key === 'Escape') { e.preventDefault(); cancel(); return; }
    if (e.key !== 'Tab') return;
    const focusable = [...(popupRef.current?.querySelectorAll<HTMLElement>('input, button:not(:disabled)') ?? [])];
    if (focusable.length === 0) return;
    const at = focusable.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey ? (at <= 0 ? focusable.length - 1 : at - 1) : (at === focusable.length - 1 ? 0 : at + 1);
    e.preventDefault();
    focusable[next].focus();
  };

  const style = placement
    ? { top: placement.top, left: placement.left, width: POPUP_WIDTH, maxHeight: placement.maxHeight, maxWidth: placement.maxWidth }
    : { top: 0, left: 0, width: POPUP_WIDTH, opacity: 0 };

  let body: ReactNode;
  if (damaged) {
    body = <>
      <div className="ref-popup-message ref-popup-problem">{damaged}</div>
      <div className="ref-popup-footer">
        <span>Esc</span>
        <button ref={removeRef} className="ref-popup-btn" onClick={remove}>Remove</button>
      </div>
    </>;
  } else if (!choices && (editing || choicesError)) {
    body = <div className="ref-popup-message">{choicesError ? `The editor could not load what references can target: ${choicesError}` : 'Loading…'}</div>;
  } else if (choices?.error) {
    body = <div className="ref-popup-message ref-popup-problem">{choices.error}</div>;
  } else if (picking) {
    body = (
      <div className="ref-popup-section">
        <div className="ref-popup-message">Pick a chapter, section, article, newsletter, page, landing, entity, claim or term in the Content Explorer…</div>
        <div className="ref-popup-actions">
          <button ref={cancelPickRef} className="ref-popup-btn" onClick={() => selection.onEndSelectTarget(null)}>Cancel</button>
        </div>
      </div>
    );
  } else if (!draft || adding) {
    let group = '';
    body = <>
      <input ref={focusRef} className="ref-popup-input" value={query}
        placeholder={adding ? (adding.replace ? `Search for what replaces ${adding.replace}` : 'Search for a target to add') : 'Search terms, numbers and titles, or paste a URL'}
        onChange={(e) => setQuery(e.target.value)} onKeyDown={onSearchKey} />
      <div className="ref-popup-list">
        {hits.length === 0 && <div className="ref-popup-message">{!choices ? 'Loading…' : query.trim() ? 'Nothing found.' : 'Type to search.'}</div>}
        {hits.map((hit, i) => {
          const heading = hitGroup(hit);
          const header = heading && heading !== group ? heading : null;
          group = heading;
          return (
            <div key={i}>
              {header && <div className="ref-popup-heading">{header}</div>}
              <HitRow hit={hit} selected={i === hitIndex} rowRef={i === hitIndex ? selectedRowRef : undefined} onPick={() => chooseHit(hit)} />
            </div>
          );
        })}
      </div>
      {notice && <div className="ref-popup-message ref-popup-problem">{notice}</div>}
      <div className="ref-popup-footer">
        <span>{adding ? 'Enter add · Esc' : 'Enter choose · Esc'}</span>
        <span className="ref-popup-actions">
          {adding && <button className="ref-popup-btn" onClick={() => { setAdding(null); setQuery(''); }}>Back</button>}
          <button className="ref-popup-btn" disabled={selection.selectingSelectorId !== null} onClick={pickInSidebar}>Pick in sidebar</button>
        </span>
      </div>
    </>;
  } else {
    const textProblem = textModeProblem(draft);
    const template = draft.mode === 'template' ? templates.find((t) => t.name === draft.display) : undefined;
    const reorder = canReorder(draft, templates);
    const groups = targetGroups(orderedTargets(draft, templates), template, byPath);
    const heading = draft.targets.length < 2 ? 'Target'
      : reorder ? 'Targets'
      : `Targets (in reading order${template?.list && template.groupBy ? `, grouped by ${template.groupBy}` : ''})`;
    body = <>
      <div className="ref-popup-section">
        <div className="ref-popup-heading">{heading}</div>
        {groups.map((group, g) => (
          <div key={g}>
            {group.header && <div className="ref-popup-group">{group.header}</div>}
            {group.targets.map((target) => {
              const choice = byPath.get(target.path);
              const stale = !choice && REFERENCE_TARGET_KINDS.includes(target.kind);
              return (
                <div key={target.path} className="ref-popup-row ref-popup-row--static">
                  <TargetLine target={target} choice={choice} />
                  {term && term.choice === choice && (
                    <select className="ref-popup-select" title="The word the reference renders"
                      value={term.variant?.key ?? ''} onChange={(e) => chooseVariant(e.target.value)}>
                      {!term.variant && <option value="">{draft.variant} (not a variant of this term)</option>}
                      {(choice.variants ?? []).map((variant) => <option key={variant.key} value={variant.key}>{variant.canonical}</option>)}
                    </select>
                  )}
                  {stale && <span className="ref-popup-warning" data-tip={`'${target.path}' is not in the content the editor loaded.`}>not found</span>}
                  {stale && <button className="ref-popup-btn" onClick={() => setAdding({ replace: target.path })}>Re-pick</button>}
                  {reorder && <>
                    <button className="ref-popup-icon-btn" title="Move up" onClick={() => moveTarget(target.path, -1)}>↑</button>
                    <button className="ref-popup-icon-btn ref-popup-icon-btn--next" title="Move down" onClick={() => moveTarget(target.path, 1)}>↓</button>
                  </>}
                  {(choice || target.kind === 'external') && (
                    <button className={`ref-popup-icon-btn${reorder ? ' ref-popup-icon-btn--next' : ''}`} title="Open"
                      onClick={() => selection.onOpenTarget(choice ? choice.id : target.path, choice ? choice.kind : 'external')}>↗</button>
                  )}
                  <button className="ref-popup-icon-btn ref-popup-icon-btn--next" title="Remove this target" onClick={() => removeTarget(target.path)}>✕</button>
                </div>
              );
            })}
          </div>
        ))}
        <button className="ref-popup-link-btn" onClick={() => { setAdding({}); setQuery(''); }}>+ Add target</button>
      </div>
      <div className="ref-popup-modes">
        <button className={`ref-popup-mode${draft.mode === 'template' ? ' ref-popup-mode--on' : ''}`} disabled={candidates.length === 0}
          title={candidates.length === 0 ? 'No display template takes this target.' : undefined} onClick={() => switchMode('template')}>Template</button>
        <button className={`ref-popup-mode${draft.mode === 'text' ? ' ref-popup-mode--on' : ''}`} disabled={textProblem !== undefined}
          title={textProblem} onClick={() => switchMode('text')}>Text</button>
        {draft.mode === 'template' && (
          <input ref={focusRef} className="ref-popup-input ref-popup-filter" value={filter} placeholder="filter"
            onChange={(e) => setFilter(e.target.value)} onKeyDown={onDisplayKey} />
        )}
      </div>
      {draft.mode === 'template' && problem && draft.targets.length > 0 && (
        <div className="ref-popup-message ref-popup-problem">! {problem}{listed.length > 0 ? '. Choose a template:' : ''}</div>
      )}
      {draft.mode === 'template' ? (
        <div className="ref-popup-list">
          {listed.length === 0 && <div className="ref-popup-message">No template matches.</div>}
          {listed.map((template) => {
            const selected = template.name === draft.display;
            const [missing] = missingFor.get(template.name) ?? [];
            if (missing) {
              return (
                <div key={template.name} className="ref-popup-row ref-popup-row--static ref-popup-row--disabled"
                  ref={selected ? selectedRowRef : undefined}>
                  <span className="ref-popup-dim" data-tip={`'${term!.variant!.canonical}' has no '${missing}' form`}>no &apos;{missing}&apos; form</span>
                  <button className="ref-popup-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => addForm(missing)}>Add this form</button>
                  <span className="ref-popup-dim ref-popup-name" title={template.name}>{template.name}</span>
                  <span className="ref-popup-count">{template.uses[key] ?? ''}</span>
                </div>
              );
            }
            if (failsToRender(template.name)) {
              return (
                <div key={template.name} className="ref-popup-row ref-popup-row--static ref-popup-row--disabled"
                  ref={selected ? selectedRowRef : undefined}>
                  <Rendered shown={previewOf(template.name)} fallback={template.name} />
                  <span className="ref-popup-dim ref-popup-name" title={template.name}>{template.name}</span>
                  <span className="ref-popup-count">{template.uses[key] ?? ''}</span>
                </div>
              );
            }
            return (
              <div key={template.name} ref={selected ? selectedRowRef : undefined}
                className={`ref-popup-row${selected ? ' ref-popup-row--selected' : ''}`}
                onMouseDown={(e) => { e.preventDefault(); chooseTemplate(template.name); }}
                onDoubleClick={() => { if (!draftProblem({ ...draft, mode: 'template', display: template.name }, templates, byPath)) confirmItem(buildReferenceItem({ ...draft, mode: 'template', display: template.name }, templates)); }}>
                <Rendered shown={previewOf(template.name)} fallback={template.name} />
                <span className="ref-popup-dim ref-popup-name" title={template.name}>{template.name}</span>
                <span className="ref-popup-count">{template.uses[key] ?? ''}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="ref-popup-section">
          <input ref={focusRef} className="ref-popup-input" value={draft.text} placeholder="Link text, with [...] around the link"
            onChange={(e) => { const text = e.target.value; setDraft((d) => (d ? { ...d, text } : d)); }} onKeyDown={onDisplayKey} />
        </div>
      )}
      <div className="ref-popup-section ref-popup-preview">
        <span className="ref-popup-heading">Preview</span>
        {item ? <Rendered shown={shownFor(item)} />
          : draft.mode === 'template' && draft.targets.length > 0 ? <span className="ref-popup-dim">none until the template takes the targets</span>
          : <span className="ref-popup-problem">{problem}</span>}
      </div>
      <div className="ref-popup-footer">
        <span>{editing ? 'Enter apply · Esc' : 'Enter insert · Esc'}</span>
        <span className="ref-popup-actions">
          {editing && <button className="ref-popup-btn" onClick={remove}>Remove</button>}
          <button className="ref-popup-btn ref-popup-btn--primary" disabled={!item || selectedFails} onClick={confirmDraft}>{editing ? 'Apply' : 'Insert'}</button>
        </span>
      </div>
    </>;
  }

  return (
    <div ref={popupRef} className={`ref-popup${placement ? ` ref-popup--${placement.side}` : ''}`} style={style} onKeyDown={trapTab}>
      {body}
    </div>
  );
}
