import * as yaml from 'js-yaml';
import { isDeepStrictEqual } from 'util';
import { normalizeStrings } from './normalize';
import { flowValue, referencesSection } from './references';
import type { InflectedForm, TermVariant } from '@youproof.org/content-model';

/**
 * How a save writes a content file: the keys in their type's order, the strings
 * normalized, the YAML dumped at 120 columns with each multi-line string as a literal
 * block, and the `references` section put in as given. Shared by saveFromModel and
 * rewrapContentFile, so a file rewrapped from the content repo is folded exactly as a
 * save folds it.
 */
export function contentFileText(yamlDoc: Record<string, unknown>, type: string, referencesSource: string | null): string {
  const doc = { ...yamlDoc };
  if (referencesSource) doc['references'] = REFERENCES_PLACEHOLDER;
  else delete doc['references'];
  const literals: string[] = [];
  const flows: string[] = [];
  const normalized = withCaseFlowPlaceholders(normalizeStrings(reorderYamlKeys(doc, type)), flows);
  const dumped = withCaseFlows(withLiteralBlocks(yaml.dump(
    withLiteralPlaceholders(normalized, literals) as Record<string, unknown>,
    { lineWidth: 120, noCompatMode: true },
  ), literals), flows);
  return referencesSource ? withReferencesSection(dumped, referencesSource) : dumped;
}

// A term variant's cases are written one form per line in flow style, as the content
// repo writes them, so each form is dumped as a placeholder and put back after the dump.
const FLOW_PLACEHOLDER = 'yp-editor-flow-';

function withCaseFlowPlaceholders(doc: unknown, flows: string[]): unknown {
  const terms = (doc as Record<string, unknown>)['terms'];
  if (terms === null || typeof terms !== 'object') return doc;
  const mapValues = (map: unknown, fn: (value: unknown) => unknown): unknown =>
    map !== null && typeof map === 'object' && !Array.isArray(map)
      ? Object.fromEntries(Object.entries(map as Record<string, unknown>).map(([key, value]) => [key, fn(value)]))
      : map;
  const withFlowCases = (variant: unknown): unknown => {
    if (variant === null || typeof variant !== 'object' || !('cases' in variant)) return variant;
    return {
      ...(variant as Record<string, unknown>),
      cases: mapValues((variant as Record<string, unknown>)['cases'], (form) => {
        if (form === null || typeof form !== 'object' || Array.isArray(form)) return form;
        flows.push(flowValue(form));
        return FLOW_PLACEHOLDER + (flows.length - 1);
      }),
    };
  };
  const withTermFlows = (term: unknown): unknown =>
    term !== null && typeof term === 'object' && 'variants' in term
      ? { ...(term as Record<string, unknown>), variants: mapValues((term as Record<string, unknown>)['variants'], withFlowCases) }
      : term;
  return { ...(doc as Record<string, unknown>), terms: mapValues(terms, withTermFlows) };
}

function withCaseFlows(dumped: string, flows: string[]): string {
  if (flows.length === 0) return dumped;
  let placed = 0;
  const text = dumped.replace(new RegExp(`^( *[^\\s:][^:]*): ${FLOW_PLACEHOLDER}(\\d+)$`, 'gm'), (_, lead: string, index: string) => {
    placed++;
    return `${lead}: ${flows[Number(index)]}`;
  });
  if (placed !== flows.length) {
    throw new Error("A term's cases could not be put in their place in the file, so nothing was saved.");
  }
  return text;
}

export interface WrittenTerm {
  name: string;
  slug: string;
  display: string;
  default: string;
  variants: Record<string, TermVariant>;
}

/**
 * A file's `terms` map, each term as `slug`, `display`, `default` and `variants`,
 * and each variant as `canonical`, `synonym` and `cases`, in that order. An empty
 * slug or display is left out: the site falls back to the map key for a slug, and
 * `slug: ''` would be rejected. A variant's `synonym` and `cases` are written only
 * when it has them.
 */
export function termsYaml(terms: readonly WrittenTerm[]): Record<string, unknown> {
  return Object.fromEntries(terms.map((term) => [term.name, {
    ...(term.slug ? { slug: term.slug } : {}),
    ...(term.display ? { display: term.display } : {}),
    default: term.default,
    variants: Object.fromEntries(Object.entries(term.variants).map(([key, variant]) => [key, variantYaml(variant)])),
  }]));
}

function variantYaml(variant: TermVariant): Record<string, unknown> {
  return {
    canonical: variant.canonical,
    ...(typeof variant.synonym === 'boolean' ? { synonym: variant.synonym } : {}),
    ...(variant.cases ? { cases: Object.fromEntries(Object.entries(variant.cases).map(([key, form]) => [key, formYaml(form)])) } : {}),
  };
}

function formYaml(form: InflectedForm): Record<string, unknown> {
  return { base: form.base, ...(form.suffix !== undefined ? { suffix: form.suffix } : {}) };
}

/** The types whose files the editor saves. */
export const SAVED_TYPES = ['chapter', 'section', 'definition', 'theorem', 'proof', 'remark', 'article', 'newsletter', 'page', 'landing'];

/**
 * The text a save writes for this file when its data is unchanged, as an edit
 * elsewhere in the file would write it, or null for a file of a type the editor
 * doesn't save. Throws when that text wouldn't read back as the file's data.
 */
export function rewrapContentFile(source: string): string | null {
  const doc = yaml.load(source, { schema: yaml.CORE_SCHEMA }) as Record<string, unknown> | null;
  if (!doc || typeof doc !== 'object' || !SAVED_TYPES.includes(doc['type'] as string)) return null;
  const text = contentFileText(doc, doc['type'] as string, referencesSection(source));
  if (!isDeepStrictEqual(yaml.load(text, { schema: yaml.CORE_SCHEMA }), doc)) {
    throw new Error('A save would change its data, so it is not rewrapped.');
  }
  return text;
}

// js-yaml would rewrite the list's one-item-per-line flow style, so the section is
// put in after the dump, in place of a placeholder that keeps the key's position.
const REFERENCES_PLACEHOLDER = 'yp-editor-references';

function withReferencesSection(dumped: string, section: string): string {
  const lines = dumped.split('\n');
  const placeholder = `references: ${REFERENCES_PLACEHOLDER}`;
  const at = lines.indexOf(placeholder);
  if (at === -1 || lines.indexOf(placeholder, at + 1) !== -1) {
    throw new Error('The references list could not be put in its place in the file, so nothing was saved.');
  }
  lines.splice(at, 1, section.replace(/\n$/, ''));
  return lines.join('\n');
}

// The only strings that keep their newlines through normalizeStrings are formula
// sources, whose lines are the formula's rows. js-yaml folds a multi-line string once
// one of its lines passes the width, and a folded block puts a blank line between the
// rows, so each one is dumped as a placeholder and put back as a literal block.
const LITERAL_PLACEHOLDER = 'yp-editor-literal-';

function withLiteralPlaceholders(value: unknown, literals: string[]): unknown {
  if (Array.isArray(value)) return value.map((item) => withLiteralPlaceholders(item, literals));
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  const result: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    const literal = typeof v === 'string' && v.includes('\n') ? literalBlockLines(v) : null;
    if (literal) {
      result[key] = LITERAL_PLACEHOLDER + literals.length;
      literals.push(literal);
    } else {
      result[key] = withLiteralPlaceholders(v, literals);
    }
  }
  return result;
}

// js-yaml writes a lone string unfolded as `|-` and its lines two spaces in, unless
// it needs another chomping, an indentation indicator or double quotes.
function literalBlockLines(value: string): string | null {
  const dumped = yaml.dump(value, { lineWidth: -1, noCompatMode: true });
  if (!dumped.startsWith('|-\n')) return null;
  return dumped.slice('|-\n'.length).replace(/\n$/, '').split('\n').map((line) => line.slice(2)).join('\n');
}

function withLiteralBlocks(dumped: string, literals: string[]): string {
  if (literals.length === 0) return dumped;
  let placed = 0;
  const text = dumped.replace(
    new RegExp(`^((?: *- )* *)(.+): ${LITERAL_PLACEHOLDER}(\\d+)$`, 'gm'),
    (_, lead: string, key: string, index: string) => {
      placed++;
      const indent = ' '.repeat(lead.length + 2);
      const lines = literals[Number(index)].split('\n').map((line) => (line ? indent + line : ''));
      return [`${lead}${key}: |-`, ...lines].join('\n');
    },
  );
  if (placed !== literals.length) {
    throw new Error('A formula could not be put in its place in the file, so nothing was saved.');
  }
  return text;
}

// Key order per type — keeps saved YAML stable instead of appending keys. The
// localization fields (`slug`, `locale`), the chapter migration/listing fields
// (`excerpt`, `published-at`, `legacy-path`) and the crawler-metadata block
// (`meta`) are included so they stay in place on save (read from / written back
// verbatim, not modelled). `slug` follows `name` and `locale` follows `slug`, on
// every type that carries one — a proof and a remark carry none, since each is
// addressed by its position in the list of the node that owns it rather than by
// an identifier of its own. Keys not listed are still preserved —
// appended after these — but list everything the content emits so nothing moves.
// Types with NO entry here (book) are left untouched by reorderYamlKeys; add an
// entry when the editor gains a UI for one. The standalone types share the order
// their files are written in, which differs from the content model doc's example:
// every article, newsletter, page and landing in the content repo follows it.
const STANDALONE_ORDER = ['type', 'name', 'slug', 'locale', 'title', 'legacy-path', 'published-at', 'cookie-policy-version',
  'meta', 'thumbnail', 'excerpt', 'references', 'abstract', 'prologue', 'sections', 'epilogue'];

const CANONICAL_ORDER: Record<string, string[]> = {
  definition: ['type', 'name', 'slug', 'locale', 'title', 'label', 'claim-label', 'remarks', 'terms', 'references', 'body'],
  theorem:    ['type', 'name', 'slug', 'locale', 'title', 'label', 'claim-label', 'proofs', 'remarks', 'terms', 'references', 'body'],
  proof:      ['type', 'name', 'locale', 'title', 'label', 'remarks', 'terms', 'references', 'body'],
  remark:     ['type', 'name', 'locale', 'title', 'label', 'claim-label', 'terms', 'references', 'body'],
  section:    ['type', 'name', 'slug', 'locale', 'title', 'references', 'body'],
  part:       ['type', 'name', 'slug', 'locale', 'title', 'chapters'],
  chapter:    ['type', 'name', 'slug', 'locale', 'title', 'excerpt', 'published-at', 'legacy-path',
               'meta', 'thumbnail', 'references',
               'abstract', 'prerequisite-warning', 'prologue', 'sections', 'epilogue'],
  ...Object.fromEntries(['article', 'newsletter', 'page', 'landing'].map((type) => [type, STANDALONE_ORDER])),
};

function reorderYamlKeys(yamlDoc: Record<string, unknown>, type: string): Record<string, unknown> {
  const order = CANONICAL_ORDER[type];
  if (!order) return yamlDoc;
  const result: Record<string, unknown> = {};
  for (const key of order) {
    if (key in yamlDoc) result[key] = yamlDoc[key];
  }
  for (const key of Object.keys(yamlDoc)) {
    if (!(key in result)) result[key] = yamlDoc[key];
  }
  return result;
}
