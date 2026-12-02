import { KEBAB_CASE } from '@youproof.org/content-model';
import type { ContentTerm, InflectedForm, TermReferenceCount, TermVariant } from '../shared/types';
import { deriveSlugFromCanonical, isValidSlug } from '../shared/slug';
import { newTermId } from './termToken';

/** One case of a variant as the popup edits it. */
export interface CaseRow {
  id: string;
  key: string;
  base: string;
  suffix: string;
}

/** One variant as the popup edits it. Its key is made from its word, unless the file gave it another one. */
export interface VariantRow {
  id: string;
  /** The key the variant had when the popup opened, which the loaded references name it by. */
  loadedKey?: string;
  /** A key the file gave the variant that isn't the one its word makes, kept as it is. */
  fixedKey?: string;
  canonical: string;
  synonym: boolean;
  cases: CaseRow[];
}

/** A term as the popup edits it. */
export interface TermForm {
  id: string;
  name: string;
  slug: string;
  display: string;
  defaultRow: string;
  rows: VariantRow[];
}

let nextRowId = 0;
const rowId = (): string => `row-${nextRowId++}`;

const variantKeyFor = (word: string): string => deriveSlugFromCanonical(word) || 'variant';

function emptyRow(): VariantRow {
  return { id: rowId(), canonical: '', synonym: false, cases: [] };
}

/** The form for `term`, or for a new term with one empty variant. */
export function termForm(term?: ContentTerm): TermForm {
  const rows = Object.entries(term?.variants ?? {}).map(([key, variant]): VariantRow => ({
    id: rowId(),
    loadedKey: key,
    ...(key !== variantKeyFor(variant.canonical) ? { fixedKey: key } : {}),
    canonical: variant.canonical,
    synonym: variant.synonym === true,
    cases: Object.entries(variant.cases ?? {}).map(([caseKey, form]) => ({ id: rowId(), key: caseKey, base: form.base, suffix: form.suffix ?? '' })),
  }));
  if (rows.length === 0) rows.push(emptyRow());
  const defaultAt = term ? Object.keys(term.variants).indexOf(term.default) : -1;
  return {
    id: term?.id ?? newTermId(),
    name: term?.name ?? '',
    slug: term?.slug ?? '',
    display: term?.display ?? '',
    defaultRow: rows[Math.max(0, defaultAt)].id,
    rows,
  };
}

/** Each row's variant key, in row order: its fixed key, or the slug of its word, numbered where two would be the same. */
export function variantKeys(form: TermForm): string[] {
  const used = new Set(form.rows.flatMap((row) => (row.fixedKey ? [row.fixedKey] : [])));
  return form.rows.map((row) => {
    if (row.fixedKey) return row.fixedKey;
    const base = variantKeyFor(row.canonical);
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}-${n}`;
    used.add(key);
    return key;
  });
}

const defaultRowOf = (form: TermForm): VariantRow | undefined => form.rows.find((row) => row.id === form.defaultRow);

/** Whether the slug still follows the default variant's word: it is empty or the slug that word makes. */
export function slugFollows(form: TermForm): boolean {
  return form.slug === '' || form.slug === deriveSlugFromCanonical(defaultRowOf(form)?.canonical ?? '');
}

const updateRow = (form: TermForm, id: string, update: (row: VariantRow) => VariantRow): TermForm =>
  ({ ...form, rows: form.rows.map((row) => (row.id === id ? update(row) : row)) });

/** The form with the variant's word changed. A word of the default variant takes the slug along while it follows. */
export function setVariantWord(form: TermForm, id: string, word: string): TermForm {
  const follows = id === form.defaultRow && slugFollows(form);
  const next = updateRow(form, id, (row) => ({ ...row, canonical: word }));
  return follows ? { ...next, slug: deriveSlugFromCanonical(word) } : next;
}

/** The form with another variant as the default, which the glossary can't list as a synonym of itself. */
export function setDefaultVariant(form: TermForm, id: string): TermForm {
  if (!form.rows.some((row) => row.id === id)) return form;
  const follows = slugFollows(form);
  const next = updateRow({ ...form, defaultRow: id }, id, (row) => ({ ...row, synonym: false }));
  return follows ? { ...next, slug: deriveSlugFromCanonical(defaultRowOf(next)?.canonical ?? '') } : next;
}

export function setSynonym(form: TermForm, id: string, synonym: boolean): TermForm {
  return id === form.defaultRow ? form : updateRow(form, id, (row) => ({ ...row, synonym }));
}

export function addVariant(form: TermForm): { form: TermForm; id: string } {
  const row = emptyRow();
  return { form: { ...form, rows: [...form.rows, row] }, id: row.id };
}

/** The form without the variant. The default variant isn't removed. */
export function removeVariant(form: TermForm, id: string): TermForm {
  return id === form.defaultRow ? form : { ...form, rows: form.rows.filter((row) => row.id !== id) };
}

/** The form with a new case on the variant, its base the variant's word to start from. */
export function addCase(form: TermForm, id: string, key: string): TermForm {
  return updateRow(form, id, (row) => ({ ...row, cases: [...row.cases, { id: rowId(), key, base: row.canonical, suffix: '' }] }));
}

export function setCase(form: TermForm, id: string, caseId: string, patch: Partial<Omit<CaseRow, 'id'>>): TermForm {
  return updateRow(form, id, (row) => ({ ...row, cases: row.cases.map((c) => (c.id === caseId ? { ...c, ...patch } : c)) }));
}

export function removeCase(form: TermForm, id: string, caseId: string): TermForm {
  return updateRow(form, id, (row) => ({ ...row, cases: row.cases.filter((c) => c.id !== caseId) }));
}

/** The case keys a variant can still take: the locale's, less those it has. */
export function freeCaseKeys(row: VariantRow, declared: readonly string[]): string[] {
  const taken = new Set(row.cases.map((c) => c.key));
  return declared.filter((key) => !taken.has(key));
}

/** The term the form describes, as a token holds it and a save writes it. */
export function termFromForm(form: TermForm): ContentTerm {
  const keys = variantKeys(form);
  const variants: Record<string, TermVariant> = {};
  form.rows.forEach((row, i) => {
    const cases: Record<string, InflectedForm> = {};
    for (const c of row.cases) cases[c.key] = c.suffix ? { base: c.base, suffix: c.suffix } : { base: c.base };
    variants[keys[i]] = {
      canonical: row.canonical,
      ...(row.synonym ? { synonym: true } : {}),
      ...(row.cases.length > 0 ? { cases } : {}),
    };
  });
  return {
    id: form.id, name: form.name.trim(), slug: form.slug.trim(), display: form.display,
    default: keys[form.rows.findIndex((row) => row.id === form.defaultRow)] ?? '',
    variants,
  };
}

export interface FormContext {
  /** The keys of the file's other terms. */
  otherNames: ReadonlySet<string>;
  /** The case keys the locale declares; empty when the editor couldn't read them, and then not checked. */
  cases: readonly string[];
}

/** Why the form can't be confirmed yet, one problem per line, the first one first. */
export function termFormProblems(form: TermForm, context: FormContext): string[] {
  const problems: string[] = [];
  const name = form.name.trim();
  if (!name) problems.push('Give the term a key, the English name references find it by.');
  else if (!KEBAB_CASE.test(name)) problems.push('The key is lower-case words and digits joined by hyphens.');
  else if (context.otherNames.has(name)) problems.push(`Another term of this file has the key ${name}.`);
  const slug = form.slug.trim();
  if (slug && !isValidSlug(slug)) problems.push('The slug is lower-case words and digits joined by hyphens.');
  const words = new Map<string, number>();
  form.rows.forEach((row, i) => {
    const word = row.canonical.trim();
    const which = row.id === form.defaultRow ? 'The default variant' : `Variant ${i + 1}`;
    if (!word) problems.push(`${which} has no word.`);
    else if (words.has(word)) problems.push(`${which} has the same word as variant ${words.get(word)! + 1}.`);
    else words.set(word, i);
    const seen = new Set<string>();
    for (const c of row.cases) {
      if (seen.has(c.key)) problems.push(`${which} has the case ${c.key} twice.`);
      seen.add(c.key);
      if (context.cases.length > 0 && !context.cases.includes(c.key)) problems.push(`${which}: the locale declares no case ${c.key}.`);
      if (!c.base.trim()) problems.push(`${which}: the case ${c.key} has no base.`);
    }
  });
  return problems;
}

/** How many loaded references name the variant: those that name its key, and for the default, those that name none. */
export function variantUses(row: VariantRow, counts: TermReferenceCount | undefined): number {
  return row.loadedKey ? counts?.variants[row.loadedKey] ?? 0 : 0;
}

/** Why the variant can't be removed: the default can't, nor one that references use. */
export function variantRemovalBlock(form: TermForm, row: VariantRow, counts: TermReferenceCount | undefined): string | undefined {
  if (row.id === form.defaultRow) return 'The default variant can\'t be removed. Make another variant the default first.';
  const uses = variantUses(row, counts);
  if (uses > 0) return `${uses} ${uses === 1 ? 'reference uses' : 'references use'} this variant, so it can't be removed.`;
  return undefined;
}

/** Why the term can't be deleted: another file references it. */
export function termDeletionBlock(counts: TermReferenceCount | undefined): string | undefined {
  const others = counts?.otherFiles ?? 0;
  if (others === 0) return undefined;
  return `${others} ${others === 1 ? 'reference' : 'references'} in other files name this term, so it can't be deleted.`;
}

/** What a confirm would break in the loaded references: a renamed key, and a variant whose key changes. */
export function termFormWarnings(form: TermForm, originalName: string | undefined, counts: TermReferenceCount | undefined): string[] {
  if (!counts) return [];
  const warnings: string[] = [];
  if (originalName !== undefined && form.name.trim() !== originalName && counts.total > 0) {
    warnings.push(`${counts.total} ${counts.total === 1 ? 'reference names' : 'references name'} the key ${originalName}, and won't find the term under a new key.`);
  }
  const keys = variantKeys(form);
  form.rows.forEach((row, i) => {
    const uses = variantUses(row, counts);
    if (row.loadedKey && keys[i] !== row.loadedKey && uses > 0) {
      warnings.push(`${uses} ${uses === 1 ? 'reference names' : 'references name'} the variant ${row.loadedKey}, whose key becomes ${keys[i]}.`);
    }
  });
  return warnings;
}
