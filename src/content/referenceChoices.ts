import {
  labels, fqnJoin, isExternalTarget, parseFqn, parseRefTarget, type LabelRegistry, type PathRefTarget,
} from '@youproof.org/content-model';
import { groupKeys, templateLabelCases, type DisplayTemplateCollection } from '@youproof.org/display-templates';
import type { DisplayTemplateChoice, ReferenceChoices, ReferenceTargetChoice, TermVariantChoice } from '../protocol/contentTypes';
import { REFERENCE_TOKEN_RE } from '../protocol/referenceToken';
import { termCanonical } from '../protocol/termWords';
import type { ContentBlock, LoadedContent, Term } from './model';
import { editorOutline, type ReferenceResolution } from './numbering';

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The kinds of an item's targets as `uses` keys them: each target's kind, distinct, sorted and joined by '+'. */
export function targetKindsKey(kinds: readonly string[]): string {
  return [...new Set(kinds)].sort().join('+');
}

function kindOf(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (isExternalTarget(raw.trim())) return 'external';
  try {
    return parseFqn(raw.trim(), 'reference target').kind;
  } catch {
    return undefined;
  }
}

interface Usage {
  templates: Map<string, Record<string, number>>;
  /** Per term path, the `display` items by the variant they name, '' for none. */
  variants: Map<string, Map<string, number>>;
}

/** How the loaded files' `references` lists use each template, per kinds of targets, and each term variant. */
function countUsage(content: LoadedContent): Usage {
  const usage: Usage = { templates: new Map(), variants: new Map() };
  for (const obj of content.idToObject.values()) {
    const saved = (obj as { references?: { saved?: unknown[] } }).references?.saved;
    if (!Array.isArray(saved)) continue;
    for (const raw of saved) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      const targets = Array.isArray(item['targets']) ? item['targets'] as unknown[] : [item['target']];
      if (typeof item['display'] === 'string') {
        const kinds = targets.map(kindOf);
        if (kinds.some((kind) => kind === undefined)) continue;
        const key = targetKindsKey(kinds as string[]);
        const uses = usage.templates.get(item['display']) ?? {};
        uses[key] = (uses[key] ?? 0) + 1;
        usage.templates.set(item['display'], uses);
        if (key === 'term' && targets.length === 1) {
          const variant = typeof item['variant'] === 'string' ? item['variant'] : '';
          const variants = usage.variants.get(targets[0] as string) ?? new Map<string, number>();
          variants.set(variant, (variants.get(variant) ?? 0) + 1);
          usage.variants.set(targets[0] as string, variants);
        }
      }
    }
  }
  return usage;
}

function templateChoices(templates: DisplayTemplateCollection, usage: Usage): DisplayTemplateChoice[] {
  return Object.values(templates).map((template) => ({
    name: template.name,
    targets: [...template.targets],
    count: template.kind === 'list' ? { ...template.list.count } : { min: 1, max: 1 },
    list: template.kind === 'list',
    order: template.kind === 'list' ? template.list.order : 'sorted',
    ...(template.kind === 'list' && template.list.groupBy ? { groupBy: template.list.groupBy } : {}),
    uses: usage.templates.get(template.name) ?? {},
    labelCases: templateLabelCases(template).label,
  }));
}

function variantChoices(term: Term, uses: ReadonlyMap<string, number> | undefined): TermVariantChoice[] {
  return Object.entries(term.variants).map(([key, variant]) => ({
    key,
    canonical: variant.canonical,
    ...(variant.synonym ? { synonym: true } : {}),
    cases: Object.keys(variant.cases ?? {}),
    uses: (uses?.get(key) ?? 0) + (key === term.default ? uses?.get('') ?? 0 : 0),
  }));
}

/** A claim's words, for telling claims apart in a list: its text without markup, reference tokens shown as an ellipsis. */
function claimExcerpt(content: string): string | undefined {
  const plain = content
    .replace(new RegExp(REFERENCE_TOKEN_RE.source, 'g'), '…')
    .replace(/\[\[([^\]]*)\]\]/g, '$1')
    .replace(/[*^]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return undefined;
  return plain.length > 80 ? `${plain.slice(0, 79).trimEnd()}…` : plain;
}

/**
 * Everything the loaded content holds that a reference can target, under the path
 * the site's graph keys it by, which is the key set of the editor's numbering: an
 * entity under the name `editorOutline` gives it, a chapter under its book, a
 * standalone item at the top, a section under its chapter or standalone item, and a
 * claim or a term under its entity. Left out are a
 * remark that nothing lists, which the path grammar gives no address, and a claim
 * inside a subsection or a details block, since the site numbers only the claims of
 * an entity's own body. With the templates, as the popup offers them, and
 * how the loaded files use each.
 */
export function buildReferenceChoices(content: LoadedContent, resolution: ReferenceResolution): ReferenceChoices {
  const { numbering, registry } = resolution;
  const { index } = numbering;
  const usage = countUsage(content);
  const targets: ReferenceTargetChoice[] = [];

  const add = (choice: Omit<ReferenceTargetChoice, 'groups' | 'position' | 'problem'>): void => {
    const target = addressable(choice.path);
    if (!target) return;
    const position = index.positions.get(choice.path);
    const problem = numbering.unnumbered(target);
    targets.push({
      ...choice,
      ...(position !== undefined ? { position } : {}),
      groups: groupKeys(target, index, registry),
      ...(problem ? { problem } : {}),
    });
  };

  for (const book of content.books) {
    const bookFqn = fqnJoin('', 'book', book.name);
    for (const part of book.parts) {
      for (const chapter of part.chapters) {
        const chapterFqn = fqnJoin(bookFqn, 'chapter', chapter.name);
        add({ path: chapterFqn, kind: 'chapter', id: chapter.id, label: index.chapters.get(chapterFqn)?.index ?? chapter.name, title: chapter.title });
        for (const section of chapter.sections) {
          const sectionFqn = fqnJoin(chapterFqn, 'section', section.name);
          add({ path: sectionFqn, kind: 'section', id: section.id, label: index.sections.get(sectionFqn)?.index ?? section.name, title: section.title });
        }
      }
    }
  }

  // A standalone item takes only `text` references, since no template accepts it,
  // and its sections are numbered within it.
  for (const item of content.standalones) {
    const itemFqn = fqnJoin('', item.type, item.name);
    add({ path: itemFqn, kind: item.type, id: item.id, label: item.title });
    for (const section of item.sections) {
      const sectionFqn = fqnJoin(itemFqn, 'section', section.name);
      add({
        path: sectionFqn, kind: 'section', id: section.id, label: index.sections.get(sectionFqn)?.index ?? section.name,
        title: section.title, owner: item.title,
      });
    }
  }

  const { names } = editorOutline(content);
  const labelOf = new Map<string, { label: string; labelName: string }>();
  for (const [entity, fqn] of names) {
    const labelName = capitalize(entityLabelName(registry, entity.locale, entity.type, entity.label));
    const number = index.embedding.get(fqn)?.index;
    labelOf.set(fqn, { label: number ? `${number} ${labelName}` : labelName, labelName });
  }
  for (const [entity, fqn] of names) {
    const { label, labelName } = labelOf.get(fqn)!;
    if (!addressable(fqn)) continue;
    const parentFqn = parseFqn(fqn, 'reference target').parentFqn;
    const owner = parentFqn ? labelOf.get(parentFqn)?.label : undefined;
    const title = 'title' in entity ? entity.title : undefined;
    add({
      path: fqn, kind: entity.type, id: entity.id, label, labelName,
      ...(title ? { title } : {}), ...(owner ? { owner } : {}),
    });
    let claims = 0;
    for (const block of entity.body as ContentBlock[]) {
      if (block.blockType !== 'claim') continue;
      const excerpt = claimExcerpt(block.content);
      add({
        path: fqnJoin(fqn, 'claim', block.name), kind: 'claim', id: block.id, label: `${++claims}.`, owner: label,
        ...(excerpt ? { title: excerpt } : {}),
      });
    }
    for (const term of entity.terms) {
      const path = fqnJoin(fqn, 'term', term.name);
      add({
        path, kind: 'term', id: term.id, label: termCanonical(term) || term.name, owner: label, ownerId: entity.id,
        defaultVariant: term.default, variants: variantChoices(term, usage.variants.get(path)),
      });
    }
  }

  const order = targets.map((target, i) => ({ target, i }));
  order.sort((a, b) => (a.target.position ?? Infinity) - (b.target.position ?? Infinity) || a.i - b.i);
  return {
    templates: templateChoices(resolution.templates ?? {}, usage),
    targets: order.map(({ target }) => target),
  };
}

/** The target a path names, or undefined when the grammar rejects it, as it does a remark that nothing lists. */
function addressable(path: string): PathRefTarget | undefined {
  try {
    const target = parseRefTarget(path, 'reference target');
    return target.type === 'external' ? undefined : target;
  } catch {
    return undefined;
  }
}

function entityLabelName(registry: LabelRegistry, locale: string, type: string, variant?: string): string {
  try {
    return labels(registry, locale, type, variant).canonical;
  } catch {
    return type;
  }
}

/**
 * The targets the file of `type` may reference. The site lets a page reference only
 * pages and URLs, which the popup takes as typed, so a page is offered pages only.
 * The page's sections aren't held to it, as the site doesn't hold them.
 */
export function referenceChoicesFor(type: string, choices: ReferenceChoices): ReferenceChoices {
  if (type !== 'page') return choices;
  return { ...choices, targets: choices.targets.filter((target) => target.kind === 'page') };
}
