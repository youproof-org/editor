import * as fs from 'fs';
import * as path from 'path';
import { isDeepStrictEqual } from 'util';
import * as vscode from 'vscode';
import * as yaml from 'js-yaml';
import type { MessageServer } from './protocol/messageServer';
import type { PanelManager } from './views/panelManager';
import type { TermFormRequests } from './views/termFormRequests';
import type { LoadedContent, Namespace, Definition, Theorem, Proof, Remark, FileReferences, Term, Standalone } from './content/model';
import {
  fqnJoin, isExternalTarget, KEBAB_CASE, KB_ENTITY_TYPES as LABELLED_ENTITY_TYPES, LABEL_TYPES, labelCases,
  type LabelRegistry, type LabelTypeName, type FqnStep, type RefTargetKind,
} from '@youproof.org/content-model';
import {
  fileReferenceTexts, readReferences, type DisplayTemplateCollection, type LocaleRulesets,
} from '@youproof.org/display-templates';
import { contentFileText, termsYaml } from './content/writer';
import { readTerms } from './content/terms';
import { referencedTermsMessage, termCanonical, type ReferencedTerm } from './protocol/termWords';
import {
  describeSavedReferenceProblems, numberReferences, referenceFileKind, referencesSectionFor,
} from './content/references';
import type { ReferenceResolution } from './content/numbering';
import { resolveReferenceTokens } from './content/referenceDisplays';
import { resolveSelfReference } from './content/selfReference';
import { buildReferenceChoices, referenceChoicesFor } from './content/referenceChoices';
import { countTermReferences } from './content/termReferences';
import { getLocales } from './content/locales';
import { resolveServicesRoot, ServicesDataError, type ServicesData } from './content/servicesData';
import type {
  ContentTreeItem,
  ContentTargetObject,
  ContentTerm,
  EntityTypeLabels,
  GetContentObjectRequest,
  SelectContentObjectRequest,
  SaveContentObjectRequest,
  SaveRecursivelyRequest,
  OpenContentObjectFileRequest,
  SetContentObjectDirtyRequest,
  BeginSelectTargetRequest,
  EndSelectTargetRequest,
  OpenExternalUrlRequest,
  GetSelfReferenceDisplaySuggestionsResponse,
  ResolveSelfReferenceRequest,
  ResolveSelfReferenceResponse,
  ResolveReferenceTokensRequest,
  ResolveReferenceTokensResponse,
  GetReferenceChoicesRequest,
  GetReferenceChoicesResponse,
  GetTermPopupDataRequest,
  GetTermPopupDataResponse,
  PanelReadyRequest,
  PanelReadyResponse,
  RequestTermFormRequest,
  ReferenceChoices,
  GetContentTreeResponse,
  GetContentObjectResponse,
  ReloadModelResponse,
  ReloadModelRequest,
} from './protocol/contentTypes';
import { STANDALONE_KINDS, type StandaloneKind } from './protocol/contentTypes';
import { selfReferencePlacements } from './protocol/referencePlacement';

// ─── Handler context ──────────────────────────────────────────────────────────

export interface HandlerContext {
  server:            MessageServer;
  panelManager:      PanelManager;
  context:           vscode.ExtensionContext;
  getContent:        () => LoadedContent;
  getServices:       () => ServicesData;
  reloadServices:    () => ServicesData;
  getSelectedId:     () => string | null;
  setSelectedId:     (id: string | null) => void;
  resetContentCache: () => void;
  /** The model was edited in place, as a save does. */
  contentChanged:    () => void;
  getActiveLocale:   () => string;
  setActiveLocale:   (locale: string) => void;
  /** The loaded locale's display templates, which a save checks the file's references against. */
  getDisplayTemplates: () => DisplayTemplateCollection;
  /** The loaded locale's rulesets, which a figure's self-reference display applies. */
  getRulesets: () => LocaleRulesets;
  /** What rendering a reference needs, or why references can't be rendered now. */
  getReferenceResolution: () => ReferenceResolution | string;
  /** The "add this form" requests the host holds for panels that aren't ready yet. */
  termForms: TermFormRequests;
}

// ─── Handler registration ─────────────────────────────────────────────────────

export function registerHandlers(ctx: HandlerContext): void {
  const { server, panelManager, getContent, getServices, reloadServices, getSelectedId, setSelectedId,
          resetContentCache, contentChanged, getActiveLocale, setActiveLocale, getDisplayTemplates,
          getRulesets, getReferenceResolution, termForms } = ctx;
  let pendingTargetSelection: { selectorId: string; allowedTypes: string[] } | null = null;
  let cachedChoices: { resolution: ReferenceResolution; choices: ReferenceChoices } | null = null;

  const referenceChoices = (): ReferenceChoices | string => {
    const resolution = getReferenceResolution();
    if (typeof resolution === 'string') return resolution;
    const cached = cachedChoices?.resolution;
    if (cachedChoices && cached && cached.numbering === resolution.numbering && cached.templates === resolution.templates &&
        cached.registry === resolution.registry) {
      return cachedChoices.choices;
    }
    const choices = buildReferenceChoices(getContent(), resolution);
    cachedChoices = { resolution, choices };
    return choices;
  };

  server.onRequest('getContentTree', async (): Promise<GetContentTreeResponse> => {
    return {
      ...buildContentTree(getContent()),
      selectedId: getSelectedId(),
      locales: getLocales(),
      activeLocale: getActiveLocale(),
    };
  });

  server.onRequest('getContentObject', async (params): Promise<GetContentObjectResponse> => {
    const p = params as GetContentObjectRequest;
    const content = getContent();
    const obj = content.idToObject.get(p.id) as Record<string, unknown> | undefined;
    if (!obj) throw new Error(`Object not found: ${p.id}`);

    const type  = obj['type'] as string;
    const base  = {
      id: p.id, name: obj['name'] as string, title: obj['title'] as string | undefined,
      ...((obj['references'] as FileReferences | undefined)?.isDictionary ? { hasReferencesDictionary: true } : {}),
    };
    const terms   = serializeTerms(Array.isArray(obj['terms']) ? obj['terms'] as unknown[] : []);
    const ns      = obj['namespacePath'] as string;
    const allBlocks: unknown[] = blockFieldsOf(type)
      .flatMap((field) => (Array.isArray(obj[field]) ? obj[field] as unknown[] : []));
    const targetObjects = buildTargetObjects(allBlocks, content);
    const selectedId = getSelectedId();

    const labelFields = KB_ENTITY_TYPES.includes(type)
      ? entityLabelFields(obj, getServices())
      : {};

    let contentObject;
    if (type === 'definition' || type === 'theorem' || type === 'proof' || type === 'remark') {
      contentObject = { ...base, ...labelFields, type, namespacePath: ns, terms, body: serializeBlocks(obj['body'] as unknown[]), selectedId };
    } else if (type === 'chapter') {
      contentObject = { ...base, type,
        abstract:            serializeBlocks(obj['abstract']            as unknown[]),
        prerequisiteWarning: serializeBlocks(obj['prerequisiteWarning'] as unknown[]),
        prologue:            serializeBlocks(obj['prologue']            as unknown[]),
        epilogue:            serializeBlocks(obj['epilogue']            as unknown[]),
        selectedId };
    } else if (isStandaloneType(type)) {
      contentObject = { ...base, type,
        abstract: serializeBlocks(obj['abstract'] as unknown[]),
        prologue: serializeBlocks(obj['prologue'] as unknown[]),
        epilogue: serializeBlocks(obj['epilogue'] as unknown[]),
        selectedId };
    } else if (type === 'section') {
      const parentType = (obj['chapter'] as Record<string, unknown> | undefined)?.['type'];
      contentObject = { ...base, type, body: serializeBlocks(obj['body'] as unknown[]), selectedId,
        ...(isStandaloneType(parentType) ? { standalone: parentType } : {}) };
    } else {
      throw new Error(`Unsupported type for getContentObject: ${type}`);
    }

    return { contentObject: contentObject as unknown as GetContentObjectResponse['contentObject'], targetObjects };
  });

  /** Open or reveal the panel of the file-backed entity that holds `id`, and select `id`. */
  const openPanelFor = async (id: string, openedFrom?: string, permanent?: boolean): Promise<void> => {
    const content = getContent();

    let entityId = id;
    if (!content.idToFilePath.has(id)) {
      const parentId = findFileBacked(id, content);
      if (!parentId) throw new Error(`Cannot find file-backed parent for: ${id}`);
      entityId = parentId;
    }

    const filePath = content.idToFilePath.get(entityId)!;
    const obj   = content.idToObject.get(entityId) as Record<string, unknown> | undefined;
    const name  = typeof obj?.['name']  === 'string' ? obj['name']  as string : entityId;
    const title = typeof obj?.['title'] === 'string' ? obj['title'] as string : undefined;
    const type  = typeof obj?.['type']  === 'string' ? obj['type']  as string : '';
    if (openedFrom && openedFrom !== entityId) await panelManager.promote(openedFrom);
    panelManager.open(entityId, title ?? name, filePath, type);
    if (permanent) panelManager.promote(entityId);

    if (id !== getSelectedId()) {
      setSelectedId(id);
      server.notify('contentObjectSelected', { id });
    }
  };

  server.onRequest('selectContentObject', async (params) => {
    const p = params as SelectContentObjectRequest;
    await openPanelFor(p.id, p.openedFrom, p.permanent);
    return {};
  });

  server.onRequest('requestTermForm', async (params) => {
    const { openedFrom, ...request } = params as RequestTermFormRequest;
    if (!getContent().idToFilePath.has(request.ownerId)) throw new Error(`No file for: ${request.ownerId}`);
    await openPanelFor(request.ownerId, openedFrom);
    termForms.request(request);
    return {};
  });

  server.onRequest('panelReady', async (params): Promise<PanelReadyResponse> => {
    const p = params as PanelReadyRequest;
    return { termForm: termForms.panelReady(p.id) };
  });

  server.onRequest('saveContentObject', async (params) => {
    const p = params as SaveContentObjectRequest;
    const content  = getContent();
    const filePath = content.idToFilePath.get(p.id);
    if (!filePath) throw new Error(`No file for: ${p.id}`);
    if ('terms' in p && Array.isArray(p.terms)) assertReferencedTermsKept(content, p.id, p.terms as ContentTerm[]);

    const oldSelectedId = getSelectedId();
    let oldSelectedParentId: string | null = null;
    if (oldSelectedId && oldSelectedId !== p.id) {
      const sel = content.idToObject.get(oldSelectedId) as Record<string, unknown> | undefined;
      const parent = sel?.['parent'] as Record<string, unknown> | undefined;
      if (parent && typeof parent['id'] === 'string') {
        oldSelectedParentId = parent['id'] as string;
      }
    }

    const obj = content.idToObject.get(p.id) as WireBlock;
    if (p.entityType !== obj['type']) throw new Error(`A ${p.entityType} save was sent for ${articleOf(String(obj['type']))} ${String(obj['type'])}.`);
    const fields = blockFieldsOf(p.entityType);
    const wire = p as unknown as Record<string, unknown>;
    // Checked before the model is touched, so a refused save leaves the panel's edits to fix.
    assertStandaloneBlocksAreSound(obj, fields.map((field) => wire[field] as WireBlock[] | undefined));
    const oldBlockIds = new Set<string>();
    const newBlockIds = new Set<string>();
    for (const field of fields) collectBlockIds(obj[field] as WireBlock[] | undefined, oldBlockIds);
    for (const field of fields) {
      obj[field] = updateModelBlocks((wire[field] ?? []) as WireBlock[], obj, content.idToObject);
      collectBlockIds(obj[field] as WireBlock[], newBlockIds);
    }
    for (const id of oldBlockIds) {
      if (!newBlockIds.has(id)) content.idToObject.delete(id);
    }
    if ('terms' in p && Array.isArray(p.terms))
      updateModelTerms(obj, p.terms as ContentTerm[], content.idToObject);

    if (KB_ENTITY_TYPES.includes(p.entityType)) {
      const { label } = p as { label?: string };
      if (label) obj['label'] = label;
      else delete obj['label'];
    }
    if (CLAIM_BEARING_TYPES.includes(p.entityType)) {
      const { claimLabel } = p as { claimLabel?: string };
      if (claimLabel) obj['claimLabel'] = claimLabel;
      else delete obj['claimLabel'];
    }

    const problems = saveFromModel(p.id, content, getDisplayTemplates());
    panelManager.setDirty(p.id, false);
    reportSavedReferenceProblems(filePath, problems);
    contentChanged();

    if (oldSelectedId && !content.idToObject.has(oldSelectedId)) {
      setSelectedId(oldSelectedParentId ?? p.id);
    }
    server.notify('contentObjectUpdated', { id: p.id });
    return {};
  });

  server.onRequest('saveRecursively', async (params) => {
    const p = params as SaveRecursivelyRequest;
    const content = getContent();

    const dirtyIds = p.ids.filter(id => panelManager.isDirty(id));
    if (dirtyIds.length > 0) {
      const labels = dirtyIds.map(id => {
        const obj = content.idToObject.get(id) as Record<string, unknown> | undefined;
        return (obj?.['title'] as string | undefined) ?? (obj?.['name'] as string | undefined) ?? id;
      });
      vscode.window.showErrorMessage(
        `Save or discard unsaved changes before saving recursively: ${labels.join(', ')}`,
      );
      return {};
    }

    for (const id of p.ids) {
      reportSavedReferenceProblems(content.idToFilePath.get(id) ?? id, saveFromModel(id, content, getDisplayTemplates()));
    }
    return {};
  });

  server.onRequest('openContentObjectFile', async (params) => {
    const p = params as OpenContentObjectFileRequest;
    const filePath = getContent().idToFilePath.get(p.id);
    if (!filePath) throw new Error(`No file for: ${p.id}`);
    panelManager.promote(p.id);
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(filePath));
    return {};
  });

  server.onRequest('reloadModel', async (params): Promise<ReloadModelResponse> => {
    const p = (params ?? {}) as ReloadModelRequest;
    const content = showingServicesErrors(getContent);
    // Switch to the requested locale when valid; otherwise reload the current one.
    // The editor holds exactly one locale at a time, so a locale switch discards
    // and rebuilds the whole model (below).
    let targetLocale = p.locale && getLocales().includes(p.locale) ? p.locale : getActiveLocale();

    const allIds   = [...content.idToFilePath.keys()];
    const dirtyIds = allIds.filter(id => panelManager.isDirty(id));
    if (dirtyIds.length > 0) {
      const labels = dirtyIds.map(id => {
        const obj = content.idToObject.get(id) as Record<string, unknown> | undefined;
        return (obj?.['title'] as string | undefined) ?? (obj?.['name'] as string | undefined) ?? id;
      });
      const action = targetLocale !== getActiveLocale() ? 'switching locale' : 'reloading';
      vscode.window.showErrorMessage(
        `Save or discard unsaved changes before ${action}: ${labels.join(', ')}`,
      );
      return {
        ...buildContentTree(content),
        selectedId: getSelectedId(),
        locales: getLocales(),
        activeLocale: getActiveLocale(),
      };
    }

    const openIds = panelManager.closeAll();
    try {
      showingServicesErrors(reloadServices);
    } catch (err) {
      resetContentCache();
      throw err;
    }
    if (!getLocales().includes(targetLocale)) targetLocale = getActiveLocale();
    const sel = getSelectedId();
    let oldSelectedFilePath: string | undefined;
    if (sel) {
      const fileBackedId = content.idToFilePath.has(sel) ? sel : findFileBacked(sel, content);
      if (fileBackedId) oldSelectedFilePath = content.idToFilePath.get(fileBackedId);
    }
    const filePaths = openIds
      .map(id => content.idToFilePath.get(id))
      .filter((fp): fp is string => fp !== undefined);

    // Apply the (possibly new) locale before rebuilding the model.
    setActiveLocale(targetLocale);
    resetContentCache();
    const newContent = getContent();

    let lastReopenedId: string | null = null;
    for (const fp of filePaths) {
      const newId = newContent.filePathToId.get(fp);
      if (!newId) continue;
      const obj   = newContent.idToObject.get(newId) as Record<string, unknown> | undefined;
      const name  = typeof obj?.['name']  === 'string' ? obj['name']  as string : newId;
      const title = typeof obj?.['title'] === 'string' ? obj['title'] as string : undefined;
      const type  = typeof obj?.['type']  === 'string' ? obj['type']  as string : '';
      panelManager.open(newId, title ?? name, fp, type, true);
      lastReopenedId = newId;
    }

    let newSelectedId: string | null = oldSelectedFilePath
      ? (newContent.filePathToId.get(oldSelectedFilePath) ?? null)
      : null;
    if (!newSelectedId) newSelectedId = lastReopenedId;
    setSelectedId(newSelectedId);

    if (newSelectedId) panelManager.focusWhenReady(newSelectedId);

    return {
      ...buildContentTree(newContent),
      selectedId: newSelectedId,
      locales: getLocales(),
      activeLocale: getActiveLocale(),
    };
  });

  server.onRequest('setContentObjectDirty', async (params) => {
    const p = params as SetContentObjectDirtyRequest;
    panelManager.setDirty(p.id, true);
    panelManager.promote(p.id);
    return {};
  });

  server.onRequest('getSelfReferenceDisplaySuggestions', async (): Promise<GetSelfReferenceDisplaySuggestionsResponse> => {
    const { idToObject } = getContent();
    const counts = new Map<string, number>();
    for (const v of idToObject.values()) {
      const obj = v as Record<string, unknown>;
      if (obj['blockType'] !== 'figure') continue;
      const sr = obj['selfReference'] as { display?: string } | undefined;
      if (!sr || !sr.display) continue;
      counts.set(sr.display, (counts.get(sr.display) ?? 0) + 1);
    }
    const suggestions = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([s]) => s);
    return { suggestions };
  });

  server.onRequest('resolveReferenceTokens', async (params): Promise<ResolveReferenceTokensResponse> => {
    const p = params as ResolveReferenceTokensRequest;
    const obj = getContent().idToObject.get(p.id) as Record<string, unknown> | undefined;
    if (!obj) throw new Error(`Object not found: ${p.id}`);
    const resolution = getReferenceResolution();
    if (typeof resolution === 'string') {
      return { displays: Object.fromEntries(p.payloads.map((payload) => [payload, { error: resolution }])) };
    }
    return { displays: resolveReferenceTokens(p.payloads, String(obj['locale'] ?? getActiveLocale()), resolution) };
  });

  server.onRequest('resolveSelfReference', async (params): Promise<ResolveSelfReferenceResponse> => {
    const p = params as ResolveSelfReferenceRequest;
    const content = getContent();
    if (!content.idToObject.has(p.id)) throw new Error(`Object not found: ${p.id}`);
    return { display: resolveSelfReference(content, p.blockId, p.display, { locale: getActiveLocale(), rulesets: getRulesets() }) };
  });

  server.onRequest('getReferenceChoices', async (params): Promise<GetReferenceChoicesResponse> => {
    const p = params as GetReferenceChoicesRequest;
    const obj = getContent().idToObject.get(p.id) as Record<string, unknown> | undefined;
    if (!obj) throw new Error(`Object not found: ${p.id}`);
    const choices = referenceChoices();
    return typeof choices === 'string' ? { templates: [], targets: [], error: choices } : referenceChoicesFor(String(obj['type']), choices);
  });

  server.onRequest('getTermPopupData', async (params): Promise<GetTermPopupDataResponse> => {
    const p = params as GetTermPopupDataRequest;
    const content = getContent();
    const obj = content.idToObject.get(p.id) as Record<string, unknown> | undefined;
    if (!obj) throw new Error(`Object not found: ${p.id}`);
    const locale = String(obj['locale'] ?? getActiveLocale());
    const contentRoot = resolveContentRoot(ctx.context);
    return {
      cases: declaredCases(getServices().labelRegistry, locale),
      references: countTermReferences(content, p.id, (file) => path.relative(contentRoot, file)),
    };
  });

  server.onRequest('openExternalUrl', async (params) => {
    const p = params as OpenExternalUrlRequest;
    await vscode.env.openExternal(vscode.Uri.parse(p.url));
    return {};
  });

  server.onRequest('beginSelectTarget', async (params) => {
    if (pendingTargetSelection !== null) return {};
    const p = params as BeginSelectTargetRequest;
    pendingTargetSelection = { selectorId: p.selectorId, allowedTypes: p.allowedTypes };
    server.notify('targetSelectionStarted', { selectorId: p.selectorId, allowedTypes: p.allowedTypes });
    return {};
  });

  server.onRequest('endSelectTarget', async (params) => {
    if (pendingTargetSelection === null) return {};
    const { selectorId } = pendingTargetSelection;
    pendingTargetSelection = null;
    const p = params as EndSelectTargetRequest;
    let result: ContentTargetObject | null = null;
    if (p.targetId !== null) {
      const { idToObject } = getContent();
      const found = idToObject.get(p.targetId) as Record<string, unknown> | undefined;
      if (found) {
        const t = found['type'] as string | undefined;
        let type: string | undefined;
        if (['chapter', 'section', ...STANDALONE_KINDS, 'definition', 'theorem', 'proof', 'remark'].includes(t ?? '')) {
          type = t;
        } else if (found['blockType'] === 'claim') {
          type = 'claim';
        } else {
          const parent = found['parent'] as Record<string, unknown> | undefined;
          const parentTerms = Array.isArray(parent?.['terms']) ? parent!['terms'] as unknown[] : [];
          if (parentTerms.includes(found)) type = 'term';
        }
        if (type !== undefined) {
          const label = (found['title'] as string | undefined) ?? (found['name'] as string | undefined) ?? p.targetId;
          const choices = referenceChoices();
          const path = typeof choices === 'string' ? undefined : choices.targets.find((target) => target.id === p.targetId)?.path;
          result = { id: p.targetId, type, label, ...(path ? { path } : {}) };
        }
      }
    }
    server.notify('targetSelectionEnded', { selectorId, result });
    return {};
  });
}

// ─── Standalone items ─────────────────────────────────────────────────────────

function isStandaloneType(type: unknown): type is StandaloneKind {
  return (STANDALONE_KINDS as readonly unknown[]).includes(type);
}

/** The model fields that hold an object's blocks, which a save sends under the same names. */
function blockFieldsOf(type: string): string[] {
  if (type === 'chapter') return ['abstract', 'prerequisiteWarning', 'prologue', 'epilogue'];
  if (isStandaloneType(type)) return ['abstract', 'prologue', 'epilogue'];
  return ['body'];
}

// The text fields of a block that the site reads `[*]` in, as it reads references.
const SELF_REFERENCE_TEXT_FIELDS = ['content', 'leadIn', 'leadOut', 'caption', 'quote'];

/**
 * Refuse a save that would write what a standalone item doesn't support, in the
 * item or in one of its sections: an `embed` block, a figure's `self-reference`, or
 * a `[*]` the site would read. The site numbers neither embeds nor figures on a
 * standalone page, so none of them renders there as it does in a chapter. The
 * panel offers none of them; this catches what a file already has.
 */
function assertStandaloneBlocksAreSound(obj: WireBlock, lists: readonly (WireBlock[] | undefined)[]): void {
  const owner = obj['type'] === 'section' ? (obj['chapter'] as WireBlock | undefined) : obj;
  const kind = owner?.['type'];
  if (!isStandaloneType(kind)) return;
  const where = obj['type'] === 'section' ? `a section of ${articleOf(kind)} ${kind}` : `${articleOf(kind)} ${kind}`;
  const walk = (blocks: WireBlock[] | undefined): void => {
    for (const block of blocks ?? []) {
      const type = block['blockType'];
      if (type === 'embed') {
        throw new Error(
          `This file has an embed block, which ${where} doesn't support: the site numbers no embed on a ${kind}'s page. ` +
            'Delete the block, or reference the entity instead, then save again.',
        );
      }
      const selfReference = block['selfReference'] as { display?: string } | undefined;
      if (type === 'figure' && selfReference?.display) {
        throw new Error(
          `A figure in this file has a self-reference, which ${where} doesn't support: the site numbers no figure on a ${kind}'s page. ` +
            `Remove 'self-reference' from the figure in the YAML file, then reload the content and save again.`,
        );
      }
      const texts = SELF_REFERENCE_TEXT_FIELDS.map((field) => block[field])
        .concat(Array.isArray(block['items']) ? block['items'] : []);
      if (texts.some((text) => typeof text === 'string' && selfReferencePlacements(text).length > 0)) {
        throw new Error(
          `This file has a [*], which ${where} doesn't support: the site numbers no figure on a ${kind}'s page. ` +
            'Write the words in its place, then save again.',
        );
      }
      walk(block['blocks'] as WireBlock[] | undefined);
    }
  };
  for (const list of lists) walk(list);
}

function articleOf(kind: string): string {
  return /^[aeiou]/.test(kind) ? 'an' : 'a';
}

// ─── Content navigation helpers ───────────────────────────────────────────────

function findFileBacked(id: string, content: LoadedContent): string | null {
  let cur = content.idToObject.get(id) as { parent?: { id: string } } | undefined;
  for (let i = 0; i < 10 && cur?.parent; i++) {
    const parentId = cur.parent.id;
    if (content.idToFilePath.has(parentId)) return parentId;
    cur = content.idToObject.get(parentId) as typeof cur;
  }
  return null;
}

// ─── YAML save helpers ────────────────────────────────────────────────────────

type WireBlock = Record<string, unknown>;

/**
 * Serialize a reference target back to YAML: a single string, either a URL or a
 * fully qualified name.
 *
 * A resolved target's path is REBUILT from the object graph rather than echoed, so
 * it follows a rename or a move made in the editor. An unresolved one — a
 * well-formed path to something this editor does not offer, a book or a part, or
 * that the loaded content lacks — is written back verbatim from `fqn`.
 *
 * That last case is not defensive tidiness. Before targets became strings, an
 * unmodelled target loaded as an empty external and this function returned
 * `undefined` for it, so the caller wrote no `target` key at all: every article,
 * page and book reference lost its target on the first save of the file that
 * contained it. Returning `undefined` now means only "there is genuinely nothing to
 * write".
 */
function targetToYaml(
  target: { type: string; target: string; fqn?: string },
  content: LoadedContent,
): string | undefined {
  const { type, target: id, fqn } = target;
  if (type === 'unreadable') {
    throw new Error(
      'This file has a reference target in the old composite form, which this editor ' +
        'cannot write back. Saving would delete it. Migrate the content to path ' +
        'targets first (scripts/migrate-ref-targets.mjs in the content repo), or ' +
        'install the editor release that matches this content.',
    );
  }
  if (type === 'external') return id || undefined;
  if (type === 'unresolved' || !id) return fqn || undefined;

  const obj = content.idToObject.get(id) as Record<string, unknown> | undefined;
  if (!obj) return fqn || undefined;

  const steps = stepsForObject(obj, type as RefTargetKind, content);
  return steps ? steps.reduce((joined, step) => fqnJoin(joined, step.kind, step.name), '') : (fqn || undefined);
}

// The types a remark can hang off, per the FQN grammar (see fqn.ts in @youproof.org/content-model).
const REMARK_OWNER_TYPES = ['definition', 'theorem', 'proof'];

/**
 * The ancestor chain of a referenced object, as fully qualified name steps.
 *
 * Walks UP through the parent pointers the loader wired, which is what makes a path
 * follow the object rather than the text it was authored from. Returns null when the
 * chain cannot be completed, so the caller falls back to the authored path instead
 * of writing a truncated one.
 */
function stepsForObject(
  obj: Record<string, unknown>,
  kind: RefTargetKind,
  content: LoadedContent,
): FqnStep[] | null {
  const name = obj['name'];
  if (typeof name !== 'string') return null;
  const self: FqnStep = { kind, name };

  switch (kind) {
    case 'definition':
    case 'theorem':
      return [self];
    case 'proof': {
      // A proof's theorem is not a back-pointer on the proof, so it is found by
      // asking which theorem lists it.
      const theorem = findOwner(content, 'theorem', (t) =>
        (t['proofs'] as Record<string, unknown>[] | undefined)?.some((p) => p['id'] === obj['id']) ?? false);
      if (!theorem) return null;
      const parent = stepsForObject(theorem, 'theorem', content);
      return parent ? [...parent, self] : null;
    }
    case 'remark': {
      // Restricted to the three types that can OWN a remark: a namespace also
      // carries a `remarks` array — every remark in its folder — and being first
      // in the loader's registration order it would win this search, then end the
      // walk at `default: null` because a namespace is not addressable.
      const owner = findOwner(content, null, (o) =>
        REMARK_OWNER_TYPES.includes(o['type'] as string) &&
        ((o['remarks'] as Record<string, unknown>[] | undefined)?.some((r) => r['id'] === obj['id']) ?? false));
      if (!owner) return null;
      const ownerKind = owner['type'] as RefTargetKind;
      const parent = stepsForObject(owner, ownerKind, content);
      return parent ? [...parent, self] : null;
    }
    case 'claim':
    case 'term': {
      const parentObj = obj['parent'] as Record<string, unknown> | undefined;
      if (!parentObj || typeof parentObj['type'] !== 'string') {
        throw new Error(
          `${kind} "${name}" has no entity parent — claims nested in subsections or ` +
            `details are not supported.`,
        );
      }
      const parent = stepsForObject(parentObj, parentObj['type'] as RefTargetKind, content);
      return parent ? [...parent, self] : null;
    }
    case 'chapter': {
      const part = obj['part'] as { name: string; book: { name: string } } | undefined;
      if (!part?.book?.name) return null;
      // No part step: a chapter is addressed under its book (see fqn.ts in @youproof.org/content-model).
      return [{ kind: 'book', name: part.book.name }, self];
    }
    case 'section': {
      const chapter = obj['chapter'] as Record<string, unknown> | undefined;
      if (!chapter) return null;
      const parent = stepsForObject(chapter, chapter['type'] as RefTargetKind, content);
      return parent ? [...parent, self] : null;
    }
    case 'article':
    case 'newsletter':
    case 'page':
    case 'landing':
      return [self];
    case 'part': {
      const book = obj['book'] as { name: string } | undefined;
      if (!book?.name) return null;
      return [{ kind: 'book', name: book.name }, self];
    }
    case 'book':
      return [self];
    default:
      return null;
  }
}

/** First loaded object of `type` (or any type) satisfying `pred`. */
function findOwner(
  content: LoadedContent,
  type: string | null,
  pred: (obj: Record<string, unknown>) => boolean,
): Record<string, unknown> | undefined {
  for (const value of content.idToObject.values()) {
    const obj = value as Record<string, unknown>;
    if (type !== null && obj['type'] !== type) continue;
    if (pred(obj)) return obj;
  }
  return undefined;
}

// Types whose `terms` map the model represents. Only for these may an empty model
// mean "the author deleted the terms"; for anything else the field isn't modelled,
// so it must be left exactly as authored rather than deleted.
const TERM_BEARING_TYPES = ['definition', 'theorem', 'proof', 'remark'];

const CLAIM_BEARING_TYPES: readonly string[] = ['definition', 'theorem', 'remark'];

const KB_ENTITY_TYPES: readonly string[] = LABELLED_ENTITY_TYPES;

function reportSavedReferenceProblems(filePath: string, problems: readonly string[]): void {
  const problem = describeSavedReferenceProblems(path.basename(filePath), problems);
  if (problem) vscode.window.showErrorMessage(problem);
}

function showingServicesErrors<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof ServicesDataError) vscode.window.showErrorMessage(err.message);
    throw err;
  }
}

function declaredCases(registry: LabelRegistry | null, locale: string): string[] {
  if (!registry) return [];
  try {
    return [...labelCases(registry, locale)];
  } catch {
    return [];
  }
}

function labelVariantsFor(registry: LabelRegistry | null, locale: string, type: string): EntityTypeLabels | undefined {
  if (!registry || !Object.prototype.hasOwnProperty.call(registry, locale)) return undefined;
  if (!(LABEL_TYPES as readonly string[]).includes(type)) return undefined;
  const labels = registry[locale][type as LabelTypeName];
  return {
    default: labels.default,
    variants: Object.entries(labels.variants).map(([key, variant]) => ({ key, canonical: variant.canonical })),
  };
}

// Exported for test/services-data.test.mjs. Not part of the extension's public surface.
export function entityLabelFields(obj: Record<string, unknown>, services: ServicesData): Record<string, unknown> {
  const locale = obj['locale'] as string;
  const type = obj['type'] as string;
  const labelVariants = labelVariantsFor(services.labelRegistry, locale, type);
  const claimLabelVariants = CLAIM_BEARING_TYPES.includes(type) ? labelVariantsFor(services.labelRegistry, locale, 'claim') : undefined;
  return {
    locale,
    ...(typeof obj['label'] === 'string' ? { label: obj['label'] } : {}),
    ...(obj['hasLabelsBlock'] ? { hasLabelsBlock: true } : {}),
    ...(labelVariants ? { labelVariants } : {}),
    ...(CLAIM_BEARING_TYPES.includes(type) && typeof obj['claimLabel'] === 'string' ? { claimLabel: obj['claimLabel'] } : {}),
    ...(claimLabelVariants ? { claimLabelVariants } : {}),
    ...(services.labelRegistryError ? { labelRegistryError: services.labelRegistryError } : {}),
  };
}

/**
 * Write a content object's file from the model, merged into the YAML on disk so that
 * keys the model doesn't hold survive. The references its text holds are
 * written as the `references` list, numbered in the order the site reads them, and
 * an unchanged list is written back exactly as the file had it. A file the save
 * leaves with the same data is not rewritten. Returns what the site
 * build's reader reports about the references as written, checked against
 * `templates`; without them, nothing is checked.
 */
export function saveFromModel(id: string, content: LoadedContent, templates?: DisplayTemplateCollection): string[] {
  const filePath = content.idToFilePath.get(id);
  if (!filePath) return [];

  const obj  = content.idToObject.get(id) as WireBlock;
  const type = obj['type'] as string;

  // CORE_SCHEMA (not DEFAULT): keep YAML timestamps like `published-at:
  // 2020-03-29 22:17:00` as plain STRINGS so they round-trip verbatim. Under the
  // default schema js-yaml parses them into Date objects, which normalizeStrings
  // then flattens to `{}` (a Date has no enumerable own keys) — corrupting the
  // field on save.
  const onDisk = fs.readFileSync(filePath, 'utf8');
  const yamlDoc = yaml.load(onDisk, { schema: yaml.CORE_SCHEMA }) as Record<string, unknown>;

  // Claim and term slugs are modelled fields now (YP-173), so nothing has to be
  // rescued off the file first. What does have to happen first is the check: a
  // slug the site build would reject must stop the save while the file on disk is
  // still intact, not halfway through being rewritten.
  assertSlugsAreSound(obj, type);
  assertTermsAreSound(obj, type);
  assertStandaloneBlocksAreSound(obj, blockFieldsOf(type).map((field) => obj[field] as WireBlock[] | undefined));
  if (KB_ENTITY_TYPES.includes(type) && 'labels' in yamlDoc) {
    throw new Error(
      `${path.basename(filePath)} still has a 'labels' block, which the site no longer accepts. ` +
        `Remove it in the YAML file and name the variant with 'label' (or omit 'label' for the ` +
        `${type} default), then reload the content before saving here again.`,
    );
  }
  const references = obj['references'] as FileReferences | undefined;
  if (references?.isDictionary) {
    throw new Error(
      `${path.basename(filePath)} still has a 'references' dictionary, which the site no longer accepts. ` +
        `Convert it to a list with scripts/migrate-display-templates.mjs in the content repo, ` +
        `then reload the content before saving here again.`,
    );
  }

  if (type === 'chapter' || isStandaloneType(type)) {
    const merge = (yamlField: string, modelBlocks: WireBlock[]) => {
      if (!Array.isArray(modelBlocks) || modelBlocks.length === 0) {
        delete yamlDoc[yamlField];
        return;
      }
      const orig = (yamlDoc[yamlField] ?? []) as WireBlock[];
      yamlDoc[yamlField] = mergeBlocks(orig, modelBlocks, content);
    };
    merge('abstract',             obj['abstract']            as WireBlock[]);
    if (type === 'chapter') merge('prerequisite-warning', obj['prerequisiteWarning'] as WireBlock[]);
    merge('prologue',             obj['prologue']            as WireBlock[]);
    merge('epilogue',             obj['epilogue']            as WireBlock[]);
  } else {
    const modelBody = Array.isArray(obj['body']) ? obj['body'] as WireBlock[] : [];
    if (modelBody.length > 0) {
      const orig = (yamlDoc['body'] ?? []) as WireBlock[];
      yamlDoc['body'] = mergeBlocks(orig, modelBody, content);
    } else {
      delete yamlDoc['body'];
    }
  }

  const modelTermsArr = Array.isArray(obj['terms']) ? obj['terms'] as Term[] : [];
  if (modelTermsArr.length > 0) {
    yamlDoc['terms'] = termsYaml(modelTermsArr);
  } else if (TERM_BEARING_TYPES.includes(type)) {
    delete yamlDoc['terms'];
  }

  const kind = referenceFileKind(type);
  const items = numberReferences(yamlDoc, kind);
  const section = references && isDeepStrictEqual(items, references.saved)
    ? references.source
    : items.length > 0 ? referencesSectionFor(items) : null;

  if (KB_ENTITY_TYPES.includes(type)) {
    if (typeof obj['label'] === 'string' && obj['label']) yamlDoc['label'] = obj['label'];
    else delete yamlDoc['label'];
  }
  if (CLAIM_BEARING_TYPES.includes(type)) {
    if (typeof obj['claimLabel'] === 'string' && obj['claimLabel']) yamlDoc['claim-label'] = obj['claimLabel'];
    else delete yamlDoc['claim-label'];
  }

  const rewritten = contentFileText(yamlDoc, type, section);
  // The dump folds long strings at 120 columns, which would rewrap a file folded otherwise.
  const unchanged = isDeepStrictEqual(yaml.load(rewritten, { schema: yaml.CORE_SCHEMA }), yaml.load(onDisk, { schema: yaml.CORE_SCHEMA }));
  const written = unchanged ? onDisk : rewritten;
  if (!unchanged) fs.writeFileSync(filePath, written);
  if (references) {
    references.saved = items;
    references.source = section;
  }
  if (!templates) return [];
  const doc = yaml.load(written) as Record<string, unknown>;
  const locale = typeof obj['locale'] === 'string' ? obj['locale'] as string : '';
  return readReferences(doc['references'], { locale, templates: { [locale]: templates }, texts: fileReferenceTexts(doc, kind) }).errors;
}

function blockHeader(wire: WireBlock, type: string): WireBlock {
  const r: WireBlock = { type };
  if (wire['context'] === 'web' || wire['context'] === 'latex') r['context'] = wire['context'];
  return r;
}

/**
 * Refuse a save that would write a claim or term slug the site build rejects.
 *
 * Two rules, both mirrored from the services repo's `lib/content/graph.ts` so the
 * editor cannot green-light something CI or the build then fails on:
 *
 *  - SHAPE. A slug is a segment of the same dotted grammar a name is, so a `.`, a
 *    space or a capital makes the anchor that cites it unparseable. Checked only
 *    when the slug is non-empty — an ABSENT slug is legal (the site falls back to
 *    the English `name`), just undesirable, and that case is surfaced as a warning
 *    in the webview rather than a refusal here. Blocking it would make a
 *    half-written node unsaveable.
 *  - COLLISION, on the EFFECTIVE slug (`slug || name`, `slug || key`), which is
 *    what the anchor actually resolves to. Comparing authored slugs alone would
 *    let through a claim slugged `foo` beside a slug-less claim *named* `foo` —
 *    two claims, one anchor. Scoped per kind and per node: a claim and a term on
 *    one node may share, since they sit under distinct `allitasok.` / `fogalmak.`
 *    segments.
 *
 * Throwing is the mechanism: messageServer turns it into a response error, the
 * webview shows it, and the node stays dirty with the file untouched.
 */
function assertSlugsAreSound(obj: WireBlock, type: string): void {
  const badShape = (kind: string, id: string, slug: string): never => {
    throw new Error(
      `The ${kind} "${id}" has slug ${JSON.stringify(slug)}, which is not a valid identifier: ` +
        `it must be lowercase kebab-case (${KEBAB_CASE.source}). A slug is a segment of the ` +
        `anchor path that cites it, so it cannot contain a '.', a space or a capital.`,
    );
  };
  const collide = (kind: string, a: string, b: string, anchor: string): never => {
    throw new Error(
      `The ${kind}s "${a}" and "${b}" both anchor at "${anchor}" on this node. Two ${kind}s ` +
        `cannot share one anchor. (A ${kind} with no slug of its own anchors at its name, ` +
        `which is what collides here when only one of the two is slugged.)`,
    );
  };

  const claims: { name: string; slug: string }[] = [];
  const walk = (blocks: unknown): void => {
    if (!Array.isArray(blocks)) return;
    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue;
      const blk = b as WireBlock;
      if (blk['blockType'] === 'claim') {
        claims.push({ name: String(blk['name'] ?? ''), slug: String(blk['slug'] ?? '') });
      }
      // A claim may sit inside a `subsection` or `details`; the anchor is
      // node-scoped either way, so nesting is irrelevant to both rules above.
      walk(blk['blocks']);
    }
  };
  for (const field of ['body', 'abstract', 'prerequisiteWarning', 'prologue', 'epilogue']) {
    walk(obj[field]);
  }

  const claimAnchors = new Map<string, string>();
  for (const c of claims) {
    if (c.slug && !KEBAB_CASE.test(c.slug)) badShape('claim', c.name, c.slug);
    const anchor = c.slug || c.name;
    const prior = claimAnchors.get(anchor);
    if (prior !== undefined && prior !== c.name) collide('claim', prior, c.name, anchor);
    claimAnchors.set(anchor, c.name);
  }

  if (!TERM_BEARING_TYPES.includes(type)) return;
  const termAnchors = new Map<string, string>();
  for (const t of (Array.isArray(obj['terms']) ? obj['terms'] as WireBlock[] : [])) {
    const name = String(t['name'] ?? '');
    const slug = String(t['slug'] ?? '');
    if (slug && !KEBAB_CASE.test(slug)) badShape('term', name, slug);
    const anchor = slug || name;
    const prior = termAnchors.get(anchor);
    if (prior !== undefined && prior !== name) collide('term', prior, name, anchor);
    termAnchors.set(anchor, name);
  }
}

/**
 * Refuse a save that would write a term the loader then rejects, which would make
 * the whole file unloadable. The case keys aren't checked here: the editor writes
 * back only the cases the file had when it loaded, and those were checked then.
 */
function assertTermsAreSound(obj: WireBlock, type: string): void {
  if (!TERM_BEARING_TYPES.includes(type) || !Array.isArray(obj['terms']) || obj['terms'].length === 0) return;
  const terms = obj['terms'] as Term[];
  const unnamed = terms.find((term) => !termCanonical(term));
  if (unnamed) throw new Error(`The term "${unnamed.name}" has no canonical form. Fill it in before saving.`);
  const { errors } = readTerms(termsYaml(terms), String(obj['locale'] ?? ''));
  if (errors.length > 0) {
    throw new Error(`The terms can't be saved as they are, since the site build would reject them: ${errors.join('; ')}`);
  }
}

/**
 * Refuse a save that leaves out a term other files reference, which would leave
 * those references with nothing to point at. The panel blocks every way of
 * deleting such a term's token; this is the backstop, run before the model or the
 * file is touched. A term counts as kept while one of the saved terms has its id
 * or its key, since a reference finds the term by its key.
 */
function assertReferencedTermsKept(content: LoadedContent, id: string, incoming: readonly ContentTerm[]): void {
  const obj = content.idToObject.get(id) as { terms?: Term[] } | undefined;
  const modelTerms = Array.isArray(obj?.terms) ? obj.terms : [];
  const kept = (term: Term) => incoming.some((t) => t.id === term.id || t.name === term.name);
  const removed = modelTerms.filter((term) => !kept(term));
  if (removed.length === 0) return;
  const counts = countTermReferences(content, id);
  const referenced: ReferencedTerm[] = removed.flatMap((term) => {
    const count = counts[term.id];
    return count && count.otherFiles > 0
      ? [{ word: termCanonical(term) || term.name, references: count.otherFiles, files: count.fromOtherFiles.length }]
      : [];
  });
  if (referenced.length > 0) throw new Error(referencedTermsMessage(referenced));
}

function blockToYaml(
  wire: WireBlock,
  orig: WireBlock,
  content: LoadedContent,
): WireBlock {
  const bt = wire['blockType'] as string;
  if (bt === 'embed') {
    const r = blockHeader(wire, bt);
    if (wire['showTitle']) r['show-title'] = wire['showTitle'];
    const target = wire['target'] as { type: string; target: string } | undefined;
    if (target) {
      const yt = targetToYaml(target, content);
      if (yt) r['target'] = yt;
    }
    return r;
  }
  switch (bt) {
    case 'narrative': {
      const r = blockHeader(wire, 'narrative');
      r['content'] = wire['content'];
      return r;
    }
    case 'formula': {
      const r = blockHeader(wire, 'formula');
      if (wire['leadIn'])  r['lead-in']  = wire['leadIn'];
      r['content'] = wire['content'];
      if (wire['leadOut']) r['lead-out'] = wire['leadOut'];
      return r;
    }
    case 'claim': {
      const r = blockHeader(wire, 'claim');
      r['name']    = wire['name'];
      // `slug` sits right after `name`, matching where it sits on the addressable
      // types (chapter/section) and in CANONICAL_ORDER in content/writer.ts.
      // The only identifier this editor lets an author type: a new claim block is
      // created with an empty name. It becomes a segment of a dotted path — a
      // reference to it is `...claims.{name}` — so a `.` or a space would make that
      // reference unparseable, and the site build would reject it far from here.
      const claimName = wire['name'];
      if (typeof claimName !== 'string' || !KEBAB_CASE.test(claimName)) {
        throw new Error(
          `Claim name ${JSON.stringify(claimName)} is not a valid identifier: it must be ` +
            `lowercase kebab-case (${KEBAB_CASE.source}). A claim name is part of the ` +
            `path that references it, so it cannot contain a '.', a space or a capital.`,
        );
      }
      // Shape and collisions were settled in assertSlugsAreSound before the first
      // field was rewritten. Omitted when empty — the site falls back to `name`.
      if (wire['slug']) r['slug'] = wire['slug'];
      r['content'] = wire['content'];
      if (wire['formula']) r['formula'] = wire['formula'];
      return r;
    }
    case 'ordered-list':
    case 'unordered-list': {
      const r = blockHeader(wire, bt);
      if (wire['leadIn']) r['lead-in'] = wire['leadIn'];
      r['items'] = Array.isArray(wire['items']) ? [...wire['items']] : wire['items'];
      return r;
    }
    case 'typewriter': {
      const r = blockHeader(wire, 'typewriter');
      if (wire['leadIn']) r['lead-in'] = wire['leadIn'];
      r['rows'] = Array.isArray(wire['rows']) ? [...wire['rows']] : wire['rows'];
      return r;
    }
    case 'quote': {
      const r = blockHeader(wire, 'quote');
      if (wire['leadIn']) r['lead-in'] = wire['leadIn'];
      r['quote'] = wire['quote'];
      if (wire['author']) r['author'] = wire['author'];
      return r;
    }
    case 'figure': {
      const r = blockHeader(wire, 'figure');
      const sr = wire['selfReference'] as { display: string } | undefined;
      if (sr && sr.display) r['self-reference'] = { display: sr.display };
      if (wire['leadIn'])   r['lead-in']  = wire['leadIn'];
      r['src'] = wire['src'];
      if (wire['alt'])      r['alt']      = wire['alt'];
      if (wire['caption'])  r['caption']  = wire['caption'];
      if (wire['size'])     r['size']     = wire['size'];
      return r;
    }
    case 'subsection': {
      const origChildren = ((orig['blocks'] ?? orig['body'] ?? []) as WireBlock[]);
      const wireChildren = ((wire['blocks'] ?? []) as WireBlock[]);
      const r = blockHeader(wire, 'subsection');
      r['title']  = wire['title'];
      r['blocks'] = mergeBlocks(origChildren, wireChildren, content);
      return r;
    }
    case 'details': {
      const origChildren = ((orig['blocks'] ?? orig['body'] ?? []) as WireBlock[]);
      const wireChildren = ((wire['blocks'] ?? []) as WireBlock[]);
      const r = blockHeader(wire, 'details');
      if (wire['title']) r['title'] = wire['title'];
      r['blocks'] = mergeBlocks(origChildren, wireChildren, content);
      return r;
    }
    default: return orig;
  }
}

function mergeBlocks(
  orig: WireBlock[],
  wire: WireBlock[],
  content: LoadedContent,
): WireBlock[] {
  return wire.map((w, i) => blockToYaml(w, orig[i] ?? {}, content));
}

// Exported for the round-trip test (test/save-roundtrip.test.mjs): this is the
// webview's half of a term save, where a dropped field would bite before
// saveFromModel ever sees it. Not part of the extension's public surface.
export function updateModelTerms(obj: WireBlock, incoming: ContentTerm[], idToObject: Map<string, unknown>): void {
  const modelTerms = Array.isArray(obj['terms']) ? obj['terms'] as WireBlock[] : [];
  obj['terms'] = incoming.map(t => {
    const existing = modelTerms.find(m => m['id'] === t.id);
    if (existing) {
      existing['name'] = t.name; existing['slug'] = t.slug; existing['display'] = t.display;
      existing['default'] = t.default; existing['variants'] = t.variants;
      return existing;
    }
    const newTerm: WireBlock = { id: t.id, name: t.name, slug: t.slug, display: t.display, default: t.default, variants: t.variants, parent: obj };
    idToObject.set(t.id, newTerm);
    return newTerm;
  });
  for (const m of modelTerms) {
    if (!incoming.some(t => t.id === m['id'])) idToObject.delete(m['id'] as string);
  }
}

// The wire carries only a target's type and ID, so the path the loader kept is
// carried over while the target is unchanged. Without it, a target the editor can't
// resolve, which has no ID, is written back as no target at all.
type WireTarget = { type: string; target: string; fqn?: string };

function carryAuthoredPath(previous: WireTarget | undefined, next: WireTarget): WireTarget {
  return previous?.fqn && previous.type === next.type && previous.target === next.target
    ? { ...next, fqn: previous.fqn }
    : next;
}

function applyWireToBlock(model: WireBlock, wire: WireBlock, parent: WireBlock): void {
  model['id']        = wire['id'];
  model['blockType'] = wire['blockType'];
  model['parent']    = parent;

  const bt = wire['blockType'] as string;
  if (bt === 'embed') {
    if ('targetType' in wire || 'targetId' in wire) {
      model['target'] = carryAuthoredPath(
        model['target'] as WireTarget | undefined,
        { type: String(wire['targetType'] ?? ''), target: String(wire['targetId'] ?? '') },
      );
    }
    if ('showTitle' in wire) model['showTitle'] = wire['showTitle'];
    else delete model['showTitle'];
    return;
  }
  // Mirrors serializeBlock's list — see the note there. A field absent from `wire`
  // is DELETED from the model, so anything the serializer does not send is lost
  // here even if the model had it.
  for (const f of ['content', 'leadIn', 'leadOut', 'formula', 'quote', 'author', 'title', 'name', 'slug', 'src', 'alt', 'caption', 'size']) {
    if (f in wire) model[f] = wire[f]; else delete model[f];
  }
  if (Array.isArray(wire['items'])) model['items'] = [...wire['items'] as unknown[]];
  if (Array.isArray(wire['rows']))  model['rows']  = [...wire['rows']  as unknown[]];

  if (bt === 'figure') {
    const sr = wire['selfReference'] as { display: string } | undefined;
    if (sr && sr.display) model['selfReference'] = { display: sr.display };
    else delete model['selfReference'];
  }
}

export function updateModelBlocks(
  wireBlocks: WireBlock[],
  parent: WireBlock,
  idToObject: Map<string, unknown>,
): WireBlock[] {
  return wireBlocks.map(wire => {
    let model = idToObject.get(wire['id'] as string) as WireBlock | undefined;
    if (!model) {
      model = {} as WireBlock;
      idToObject.set(wire['id'] as string, model);
    }
    applyWireToBlock(model, wire, parent);
    if (Array.isArray(wire['blocks'])) {
      model['blocks'] = updateModelBlocks(wire['blocks'] as WireBlock[], model, idToObject);
    }
    return model;
  });
}

function collectBlockIds(blocks: WireBlock[] | undefined, out: Set<string>): void {
  if (!Array.isArray(blocks)) return;
  for (const b of blocks) {
    out.add(b['id'] as string);
    if (Array.isArray(b['blocks'])) collectBlockIds(b['blocks'] as WireBlock[], out);
  }
}

// ─── Content serialization helpers ────────────────────────────────────────────

// Every string field the webview edits has to be listed here, in
// applyWireToBlock below, AND in blockToYaml. A field missing from this one is
// invisible in the editor; missing from the next, an edit to it is silently
// dropped. `slug` was missing from both when claims first gained one.
function serializeBlock(b: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { id: b['id'], blockType: b['blockType'] };
  for (const key of ['content', 'leadIn', 'leadOut', 'formula', 'name', 'slug', 'src', 'alt', 'caption', 'size', 'quote', 'author', 'title']) {
    if (typeof b[key] === 'string') result[key] = b[key];
  }
  if (Array.isArray(b['items']))  result['items']  = b['items'];
  if (Array.isArray(b['rows']))   result['rows']   = b['rows'];
  if (Array.isArray(b['blocks'])) result['blocks'] = serializeBlocks(b['blocks'] as unknown[]);
  const target = b['target'] as { type: string; target: string } | undefined;
  if (target) { result['targetType'] = target.type; result['targetId'] = target.target; }
  if (typeof b['showTitle'] === 'boolean') result['showTitle'] = b['showTitle'];
  const sr = b['selfReference'] as { display: string } | undefined;
  if (sr && sr.display) result['selfReference'] = { display: sr.display };
  return result;
}

export function serializeBlocks(blocks: unknown[]): Record<string, unknown>[] {
  return (blocks as Array<Record<string, unknown>>).map(serializeBlock);
}

// `slug` is not optional on the wire: updateModelTerms assigns whatever comes
// back, so a term serialized without one returns `undefined` and the writer then
// omits the key — deleting a slug that was only ever missing from THIS function.
export function serializeTerms(raw: unknown[]): Array<Record<string, unknown>> {
  return (raw as Array<Record<string, unknown>>).map(t => ({
    id: t['id'], name: t['name'], slug: t['slug'] ?? '',
    display: t['display'], default: t['default'], variants: t['variants'],
  }));
}

// ─── Target object map builder ────────────────────────────────────────────────

function buildTargetObjects(blocks: unknown[], content: LoadedContent): Record<string, ContentTargetObject> {
  const result: Record<string, ContentTargetObject> = {};
  const addTarget = (tgt: { type: string; target: string } | undefined): void => {
    const targetId = tgt?.target;
    if (!targetId || result[targetId]) return;
    if (tgt?.type === 'external') {
      result[targetId] = { id: targetId, type: 'external', label: targetId };
      return;
    }
    const targetObj = content.idToObject.get(targetId) as Record<string, unknown> | undefined;
    if (!targetObj) return;
    const type  = (targetObj['type'] as string | undefined) ?? tgt?.type ?? 'unknown';
    const label = (targetObj['title'] as string | undefined) ?? (targetObj['name'] as string | undefined) ?? targetId;
    result[targetId] = { id: targetId, type, label };
  };

  const walk = (bs: unknown[]): void => {
    for (const b of bs as Array<Record<string, unknown>>) {
      const bt = b['blockType'] as string | undefined;
      if (bt === 'embed') {
        addTarget(b['target'] as { type: string; target: string } | undefined);
      }
      if (Array.isArray(b['blocks'])) walk(b['blocks'] as unknown[]);
    }
  };
  walk(blocks);

  return result;
}

// ─── Content tree builder ─────────────────────────────────────────────────────

const STANDALONE_GROUP_LABELS: Record<StandaloneKind, string> = {
  article: 'Articles',
  newsletter: 'Newsletters',
  page: 'Pages',
  landing: 'Landing pages',
};

export function buildContentTree(content: LoadedContent): Pick<GetContentTreeResponse, 'books' | 'kb' | 'standalones'> {
  function termItems(terms: Array<{ id: string; name: string }>): ContentTreeItem[] {
    return terms.map(t => ({ id: t.id, type: 'term' as const, label: `${t.name}`, isFileBacked: false, children: [] }));
  }

  function claimItems(body: Array<Record<string, unknown>>): ContentTreeItem[] {
    return body
      .filter(b => b['blockType'] === 'claim')
      .map(b => ({ id: b['id'] as string, type: 'claim' as const, label: b['name'] as string, isFileBacked: false, children: [] }));
  }

  function entityChildren(entity: Definition | Theorem | Proof | Remark): ContentTreeItem[] {
    const anyEntity = entity as unknown as Record<string, unknown>;
    const terms  = Array.isArray(anyEntity['terms']) ? anyEntity['terms'] as Array<{ id: string; name: string }> : [];
    const body   = entity.body as unknown as Array<Record<string, unknown>>;
    return [...termItems(terms), ...claimItems(body)];
  }

  function entityToTree(entity: Definition | Theorem | Proof | Remark): ContentTreeItem {
    const subEntityChildren: ContentTreeItem[] = [];
    if (entity.type === 'theorem') {
      for (const p of entity.proofs) subEntityChildren.push(entityToTree(p));
    }
    if (entity.type !== 'remark') {
      for (const r of (entity as { remarks?: Remark[] }).remarks ?? []) {
        subEntityChildren.push(entityToTree(r));
      }
    }
    const label = ('title' in entity && entity.title) ? entity.title : entity.name;
    return {
      id: entity.id, type: entity.type, label,
      isFileBacked: entity.filePath !== null,
      children: [...subEntityChildren, ...entityChildren(entity)],
    };
  }

  function nsToTree(ns: Namespace): ContentTreeItem {
    const children: ContentTreeItem[] = [];
    for (const sub of ns.subNamespaces) children.push(nsToTree(sub));

    const attachedProofIds  = new Set<string>();
    const attachedRemarkIds = new Set<string>();
    for (const d of ns.definitions) for (const r of d.remarks)  attachedRemarkIds.add(r.id);
    for (const t of ns.theorems) {
      for (const p of t.proofs)   attachedProofIds.add(p.id);
      for (const r of t.remarks)  attachedRemarkIds.add(r.id);
    }
    for (const p of ns.proofs) for (const r of p.remarks) attachedRemarkIds.add(r.id);

    for (const d of ns.definitions) children.push(entityToTree(d));
    for (const t of ns.theorems)    children.push(entityToTree(t));
    for (const p of ns.proofs)      if (!attachedProofIds.has(p.id))  children.push(entityToTree(p));
    for (const r of ns.remarks)     if (!attachedRemarkIds.has(r.id)) children.push(entityToTree(r));

    return { id: ns.id, type: 'namespace', label: ns.title, isFileBacked: ns.filePath !== null, children };
  }

  const books: ContentTreeItem[] = content.books.map(book => ({
    id: book.id, type: 'book', label: book.title, isFileBacked: book.filePath !== null,
    children: book.parts.map(part => ({
      id: part.id, type: 'part', label: part.title, isFileBacked: part.filePath !== null,
      children: part.chapters.map(chapter => ({
        id: chapter.id, type: 'chapter', label: chapter.title, isFileBacked: chapter.filePath !== null,
        children: chapter.sections.map(section => ({
          id: section.id, type: 'section' as const, label: section.title, isFileBacked: section.filePath !== null,
          children: [],
        })),
      })),
    })),
  }));

  const standaloneItem = (item: Standalone): ContentTreeItem => ({
    id: item.id, type: item.type, label: item.title, isFileBacked: true,
    children: item.sections.map(section => ({
      id: section.id, type: 'section' as const, label: section.title, isFileBacked: true, children: [],
    })),
  });
  const standalones: ContentTreeItem[] = STANDALONE_KINDS.flatMap((kind) => {
    const items = content.standalones.filter((item) => item.type === kind);
    return items.length === 0 ? [] : [{
      id: `__group:${kind}`, type: 'group' as const, label: STANDALONE_GROUP_LABELS[kind], isFileBacked: false,
      children: items.map(standaloneItem),
    }];
  });

  return { books, kb: content.kb.map(nsToTree), standalones };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function resolveContentRoot(context: vscode.ExtensionContext): string {
  const configured = vscode.workspace.getConfiguration('youproof').get<string>('contentRoot')?.trim();
  if (!configured) {
    throw new Error('youproof.contentRoot is not set. Add it to your workspace settings.');
  }
  if (path.isAbsolute(configured)) return configured;
  const base = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    ?? path.dirname(context.extensionUri.fsPath);
  return path.join(base, configured);
}

export function resolveServicesRootSetting(context: vscode.ExtensionContext, contentRoot: string): string {
  const configured = vscode.workspace.getConfiguration('youproof').get<string>('servicesRoot');
  const base = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    ?? path.dirname(context.extensionUri.fsPath);
  return resolveServicesRoot(configured, base, contentRoot);
}
