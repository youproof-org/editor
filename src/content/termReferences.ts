import { fqnJoin } from '@youproof.org/content-model';
import type { TermReferenceCount } from '../protocol/contentTypes';
import type { LoadedContent, Term } from './model';
import { editorOutline } from './numbering';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * How the loaded files' `references` lists, as loaded or last saved, use the terms
 * the entity `entityId` defines, by term id: how many items name each term, how
 * many of those are in other files, and how many name each variant, an item with
 * no `variant` counting for the default.
 */
export function countTermReferences(content: LoadedContent, entityId: string): Record<string, TermReferenceCount> {
  const entity = content.idToObject.get(entityId) as { terms?: Term[] } | undefined;
  const terms = Array.isArray(entity?.terms) ? entity.terms : [];
  if (terms.length === 0) return {};
  const fqn = [...editorOutline(content).names].find(([named]) => named.id === entityId)?.[1];
  if (!fqn) return {};
  const byPath = new Map(terms.map((term) => [fqnJoin(fqn, 'term', term.name), term]));
  const counts: Record<string, TermReferenceCount> = Object.fromEntries(terms.map((term) => [term.id, { total: 0, otherFiles: 0, variants: {} }]));
  const ownFile = content.idToFilePath.get(entityId);

  for (const [id, obj] of content.idToObject) {
    const saved = (obj as { references?: { saved?: unknown } }).references?.saved;
    if (!Array.isArray(saved)) continue;
    const file = content.idToFilePath.get(id);
    for (const item of saved) {
      if (!isRecord(item)) continue;
      const targets = Array.isArray(item['targets']) ? item['targets'] : [item['target']];
      const named = new Set(targets.flatMap((target) => (typeof target === 'string' && byPath.has(target.trim()) ? [target.trim()] : [])));
      for (const path of named) {
        const term = byPath.get(path)!;
        const count = counts[term.id];
        count.total++;
        if (file !== ownFile) count.otherFiles++;
        const variant = typeof item['variant'] === 'string' ? item['variant'] : term.default;
        count.variants[variant] = (count.variants[variant] ?? 0) + 1;
      }
    }
  }
  return counts;
}
