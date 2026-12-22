import type { TermVariant } from '@youproof.org/content-model';

// ─── Shared primitives ────────────────────────────────────────────────────────

/** The standalone items: a chapter without the book, found by directory, one kind per folder. */
export type StandaloneKind = 'article' | 'newsletter' | 'page' | 'landing';
export const STANDALONE_KINDS: readonly StandaloneKind[] = ['article', 'newsletter', 'page', 'landing'];

export type NodeType =
  | 'book' | 'part' | 'chapter' | 'section'
  | StandaloneKind
  | 'namespace'
  | 'definition' | 'theorem' | 'proof' | 'remark';

// `label` names a variant in the services label registry (mirrored in
// src/protocol/contentTypes.ts); absent means the type's default. `hasLabelsBlock`
// flags a file that still carries the per-entity `labels` block the site now
// rejects, so the editor can refuse to save it instead of rewriting it.
export interface EntityLabelFields { label?: string; hasLabelsBlock?: boolean; }

// `claimLabel` names a `claim` variant in the same registry, the noun of the
// entity's claims, read from `claim-label`; absent means the claim default. A
// proof holds no claims, so it has none.
export interface ClaimLabelFields { claimLabel?: string; }

// ─── Term (inline, no file) ───────────────────────────────────────────────────

export interface Term {
  id: string;
  name: string;
  // The localized anchor segment, `fogalmak.{slug}` on the page that renders the
  // owning node. Empty when the file has none — legal content, since the site
  // falls back to the term's key, so the editor must be able to represent it.
  slug: string;
  display: string;
  // The key of the variant that is the term's canonical form. Its synonyms are the
  // variants marked `synonym: true`.
  default: string;
  variants: Record<string, TermVariant>;
  parent: Definition | Theorem | Proof | Remark;
}

// ─── Reference target ─────────────────────────────────────────────────────────

export type RefTargetType =
  | 'chapter' | 'section'
  | StandaloneKind
  | 'definition' | 'theorem' | 'proof' | 'remark'
  | 'claim' | 'term'
  | 'external'
  // A well-formed target this editor cannot resolve: a reference to a book or a
  // part, which it doesn't offer as targets, or to something the loaded content lacks.
  // Modelled explicitly so it can be written back untouched instead of being
  // mistaken for an empty external and dropped; see RefTarget.fqn.
  | 'unresolved'
  // A target present in the YAML that this editor could not read at all — in
  // practice, content not yet migrated to path targets, where `target` is still a
  // composite object. There is nothing to write back, so saving the file would
  // delete it. Modelled so the writer can REFUSE the save instead.
  | 'unreadable';

/**
 * A reference target.
 *
 * `target` is the resolved ID of the referenced object, or the URL when
 * `type === 'external'`, or empty when unresolved.
 *
 * `fqn` is the path exactly as authored, kept for every non-external target. It is
 * what makes an unresolved target survive a save: the editor rebuilds a resolved
 * target's path from the object graph (so it follows a rename), and writes this
 * back verbatim when there is nothing to rebuild from. Without it, a reference the
 * editor does not model loses its target on the first save — which is what used to
 * happen to every article, page, landing and book reference, before the editor loaded
 * the standalone items.
 */
export interface RefTarget {
  type: RefTargetType;
  target: string;
  fqn?: string;
}

// ─── References (inline, no file) ────────────────────────────────────────────

export type RefParent = Chapter | Section | Standalone | Definition | Theorem | Proof | Remark;

/**
 * A file's `references` list as the file last had it. The editor holds each
 * reference in the token that cites it (src/protocol/referenceToken.ts), so the
 * text is where references are edited, and a save writes the list from the text.
 * What is kept here is only what writing it back needs.
 */
export interface FileReferences {
  /** The list's items as YAML parses them, when the file was loaded or last saved. */
  saved: unknown[];
  /** The `references` section exactly as the file had it then, or null when it had none. */
  source: string | null;
  /** The file still has the keyed dictionary the list replaced, which the site rejects. */
  isDictionary: boolean;
  /** What the site build's reader reports about the file's references, as loaded. */
  problems: string[];
}

// ─── Content blocks ───────────────────────────────────────────────────────────

export type BlockParent =
  | Chapter | Section | Standalone | Definition | Theorem | Proof | Remark
  | SubsectionBlock | DetailsBlock;

interface BlockBase {
  id: string;
  context?: 'web' | 'latex';
  parent: BlockParent;
}

export interface NarrativeBlock    extends BlockBase { blockType: 'narrative';      content: string; }
export interface FormulaBlock      extends BlockBase { blockType: 'formula';        leadIn?: string; content: string; leadOut?: string; }
export interface FigureBlock       extends BlockBase {
  blockType: 'figure';
  leadIn?: string; src: string; alt?: string; caption?: string;
  size?: 'small' | 'medium' | 'large';
  selfReference?: { display: string };
}
export interface OrderedListBlock  extends BlockBase { blockType: 'ordered-list';   leadIn?: string; items: string[]; }
export interface UnorderedListBlock extends BlockBase { blockType: 'unordered-list'; leadIn?: string; items: string[]; }
export interface TypewriterBlock   extends BlockBase { blockType: 'typewriter';     leadIn?: string; rows: string[]; }
export interface QuoteBlock        extends BlockBase { blockType: 'quote';          leadIn?: string; quote: string; author?: string; }
export interface SubsectionBlock   extends BlockBase { blockType: 'subsection';     title: string; blocks: ContentBlock[]; }
export interface DetailsBlock      extends BlockBase { blockType: 'details';        title?: string; blocks: ContentBlock[]; }
export interface EmbedBlock        extends BlockBase { blockType: 'embed';          target: RefTarget; showTitle?: boolean; }
export interface ClaimBlock        extends BlockBase { blockType: 'claim';          name: string; slug: string; content: string; formula?: string; }

export type ContentBlock =
  | NarrativeBlock | FormulaBlock | FigureBlock
  | OrderedListBlock | UnorderedListBlock | TypewriterBlock | QuoteBlock
  | SubsectionBlock | DetailsBlock
  | EmbedBlock | ClaimBlock;

// ─── Book hierarchy ───────────────────────────────────────────────────────────

// NOTE: `locale` mirrors the shared content schema (services:
// apps/website/lib/content/types.ts). It is modelled here because the editor
// loads/edits exactly one locale at a time (see loader.ts's locale filter).
//
// `slug` is handled two different ways, because the editor edits one of them and
// not the other:
//   * ENTITY level (definition/theorem, plus chapter/section) — NOT modelled. The
//     editor does not build URLs, so it has no reason to. It survives a save
//     because saveFromModel merges into the loaded YAML instead of reconstructing
//     it, so an unmodelled top-level key is simply left alone; CANONICAL_ORDER
//     lists `slug` so it also keeps its position in the file. A proof and a remark
//     carry no slug: each is addressed by its position in the list of the node
//     that owns it.
//   * `claim` blocks and `terms` entries — MODELLED and edited (YP-173). These are
//     reconstructed field by field on save, so before they were modelled their
//     slug had to be copied off the file and keyed back by name, which meant a
//     claim created here never got one and a renamed claim silently lost one.
//     Both now round-trip as ordinary fields.
// Adding a new unmodelled sub-field to a claim or a term still needs care: the
// writer rebuilds those objects key by key, so anything it does not know about is
// dropped on the first save.

export interface Book {
  id: string; filePath: string; type: 'book';
  name: string; title: string; locale: string;
  logo?: { src: string; alt: string };
  parts: Part[];
}

export interface Part {
  id: string; filePath: string; type: 'part';
  name: string; title: string; locale: string;
  chapters: Chapter[];
  book: Book;
}

export interface Chapter {
  id: string; filePath: string; type: 'chapter';
  name: string; title: string; locale: string;
  thumbnail?: { src: string; alt: string };
  references: FileReferences;
  abstract: ContentBlock[];
  prerequisiteWarning: ContentBlock[];
  prologue: ContentBlock[];
  sections: Section[];
  epilogue: ContentBlock[];
  part: Part;
}

export interface Section {
  id: string; filePath: string; type: 'section';
  name: string; title: string; locale: string;
  references: FileReferences;
  body: ContentBlock[];
  /** A chapter, or the standalone item whose directory holds the section. */
  chapter: Chapter | Standalone;
}

// ─── Standalone items ─────────────────────────────────────────────────────────

// An article, newsletter, page or landing: a chapter's fields without
// `prerequisite-warning`, at the top level instead of under a book. Like a
// chapter's, the metadata (`slug`, `excerpt`, `published-at`, `legacy-path`,
// `meta`, `thumbnail`, `cookie-policy-version`) isn't modelled: the save merges
// into the file, so it is kept as authored.
export interface Standalone {
  id: string; filePath: string; type: StandaloneKind;
  name: string; title: string; locale: string;
  references: FileReferences;
  abstract: ContentBlock[];
  prologue: ContentBlock[];
  sections: Section[];
  epilogue: ContentBlock[];
}

// ─── Knowledge base ───────────────────────────────────────────────────────────

export interface Namespace {
  id: string; filePath: string | null; type: 'namespace';
  name: string; title: string; locale: string;
  subNamespaces: Namespace[];
  definitions: Definition[];
  theorems: Theorem[];
  proofs: Proof[];
  remarks: Remark[];
  parent: Namespace | null;
}

export interface Definition extends EntityLabelFields, ClaimLabelFields {
  id: string; filePath: string; type: 'definition';
  name: string; namespacePath: string; locale: string;
  title?: string;
  terms: Term[];
  references: FileReferences;
  body: ContentBlock[];
  remarks: Remark[];
  namespace: Namespace;
}

export interface Theorem extends EntityLabelFields, ClaimLabelFields {
  id: string; filePath: string; type: 'theorem';
  name: string; namespacePath: string; locale: string;
  title?: string;
  terms: Term[];
  references: FileReferences;
  body: ContentBlock[];
  proofs: Proof[];
  remarks: Remark[];
  namespace: Namespace;
}

export interface Proof extends EntityLabelFields {
  id: string; filePath: string; type: 'proof';
  name: string; namespacePath: string; locale: string;
  terms: Term[];
  references: FileReferences;
  body: ContentBlock[];
  remarks: Remark[];
  namespace: Namespace;
}

export interface Remark extends EntityLabelFields, ClaimLabelFields {
  id: string; filePath: string; type: 'remark';
  name: string; namespacePath: string; locale: string;
  terms: Term[];
  references: FileReferences;
  body: ContentBlock[];
  namespace: Namespace;
}

// ─── Top-level container ──────────────────────────────────────────────────────

export interface LoadedContent {
  books: Book[];
  kb: Namespace[];
  /** Each kind's items, sorted by title. */
  standalones: Standalone[];
  /** Maps IDs of file-backed objects to their YAML file paths. */
  idToFilePath: Map<string, string>;
  /** Maps YAML file paths to the IDs of their corresponding objects. */
  filePathToId: Map<string, string>;
  /** Maps all object IDs (including inline objects) to their objects. */
  idToObject: Map<string, unknown>;
  /** Content the files name that the loader could not load. */
  problems: LoadProblem[];
}

/**
 * Where a load problem can make the editor's numbers differ from the site's: a
 * missing section renumbers its chapter or standalone item, a missing part or
 * chapter its book, and a missing book can move where any entity is first embedded.
 */
export type NumberingScope =
  | { kind: 'all' }
  | { kind: 'book'; fqn: string }
  | { kind: 'chapter'; fqn: string }
  | { kind: 'standalone'; fqn: string };

export interface LoadProblem {
  message: string;
  /** Absent when the problem changes no number, only what the editor can look up. */
  scope?: NumberingScope;
}
