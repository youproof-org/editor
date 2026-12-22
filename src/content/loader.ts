import * as fs from 'fs';
import * as path from 'path';
import yaml from 'js-yaml';
import type {
  LoadedContent, LoadProblem, NumberingScope,
  Book, Part, Chapter, Section, Standalone, StandaloneKind,
  Namespace, Definition, Theorem, Proof, Remark,
  Term, RefTarget, RefTargetType, RefParent, FileReferences,
  ContentBlock, BlockParent,
  SubsectionBlock, DetailsBlock, EmbedBlock,
  ClaimLabelFields,
  EntityLabelFields,
} from './model';
import { STANDALONE_KINDS } from './model';
import { fqnJoin, isExternalTarget, parseFqn, type FqnStep, type RefTargetKind } from '@youproof.org/content-model';
import { fileReferenceTexts, readReferences, type DisplayTemplateCollection, type ReferenceFileKind } from '@youproof.org/display-templates';
import { normalizeStrings } from './normalize';
import { collectBlockText } from '../protocol/blockText';
import { maskFormulas } from '../protocol/formula';
import { holdReferences, referencesSection } from './references';
import { readTerms } from './terms';

// Structural YAML files (a directory's own content object) — excluded when
// scanning a directory for child section files, which are matched by `name`.
const STRUCTURAL_YAML_FILES = new Set([
  'book.yaml', 'part.yaml', 'chapter.yaml',
  'article.yaml', 'newsletter.yaml', 'page.yaml', 'landing.yaml',
  'namespace.yaml',
]);

const noReferences = (): FileReferences => ({ saved: [], source: null, isDictionary: false, problems: [] });

// ─── ID generation ────────────────────────────────────────────────────────────

function genId(): string {
  return Math.random().toString().slice(2, 18).padEnd(16, '0');
}

// ─── Canonical key helpers (match website/lib/content/graph.ts) ───────────────

function entityKey(ns: string, name: string) { return `/entities${ns}/${name}`; }
function bookKey(b: string)                   { return `/books/${b}`; }
function partKey(b: string, p: string)        { return `/books/${b}/${p}`; }
function chapterKey(b: string, p: string, c: string) { return `/books/${b}/${p}/${c}`; }
function sectionKey(b: string, p: string, c: string, s: string) { return `/books/${b}/${p}/${c}/${s}`; }

// Standalone kind → the content directory its items sit in, one folder each, as the
// services graph.ts reads them.
export const STANDALONE_DIRS: Record<StandaloneKind, string> = {
  article: 'articles',
  newsletter: 'newsletter',
  page: 'pages',
  landing: 'landing',
};

// ─── Public API ───────────────────────────────────────────────────────────────

// Loads exactly ONE locale's content: every file-backed object whose `locale`
// matches (book/namespace subtrees and KB entities in other locales are skipped),
// so the in-memory model never mixes locales. A locale with no content yields an
// empty model (no error) — that's what makes the per-locale reload buttons
// forward-compatible before other locales exist.
// `templates` is the locale's display template collection, which the references are
// checked against. Without it they aren't checked, and no file has reference problems.
// `termCases` are the case keys the locale declares in the label registry, which the
// terms' cases are checked against. Without them the case keys aren't checked.
export function loadContent(
  contentRoot: string, locale: string, siteDefaultLocale: string = locale, templates?: DisplayTemplateCollection,
  termCases?: readonly string[],
): LoadedContent {
  // A content file's locale: its `locale` field, else the first locale in locales.json,
  // which is the website's default when its DEFAULT_LOCALE build setting is unset. Not
  // youproof.defaultLocale, which only picks the locale the editor opens with.
  function localeOf(data: Record<string, unknown>): string {
    const v = data['locale'];
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : siteDefaultLocale;
  }

  const idToFilePath = new Map<string, string>();
  const filePathToId = new Map<string, string>();
  const idToObject   = new Map<string, unknown>();
  const refPathToId  = new Map<string, string>(); // temporary; discarded after Pass 2
  const problems: LoadProblem[] = [];
  const problem = (message: string, scope?: NumberingScope): void => { problems.push({ message, ...(scope ? { scope } : {}) }); };
  const failure = (err: unknown): string => (err instanceof Error ? err.message : String(err));

  type PendingEntry = { set: (r: RefTarget) => void; raw: unknown };
  const pending: PendingEntry[] = [];

  // Tracks entity lists keyed by namespace path, used in Pass 2 for wiring
  type EntityLists = { defs: Definition[]; thms: Theorem[]; proofs: Proof[]; remarks: Remark[] };
  const entityListsByNs = new Map<string, EntityLists>();
  // Temporary storage: entity id → raw name arrays for Pass 2 wiring
  const remarkNames = new Map<string, string[]>(); // entityId → remark names
  const proofNames  = new Map<string, string[]>(); // theoremId → proof names

  function registerFile(id: string, fp: string): void {
    idToFilePath.set(id, fp);
    filePathToId.set(fp, id);
  }
  function reg(id: string, obj: unknown): void { idToObject.set(id, obj); }
  function regRef(key: string, id: string): void { refPathToId.set(key, id); }

  // ─── YAML helpers ─────────────────────────────────────────────────────────────

  function readYaml(fp: string): Record<string, unknown> {
    const raw = yaml.load(fs.readFileSync(fp, 'utf-8'));
    const obj = (raw && typeof raw === 'object' && !Array.isArray(raw))
      ? (raw as Record<string, unknown>) : {};
    return normalizeStrings(obj) as Record<string, unknown>;
  }

  function readYamlArray(fp: string): string[] {
    const raw = yaml.load(fs.readFileSync(fp, 'utf-8'));
    const normalized = normalizeStrings(raw);
    return Array.isArray(normalized) ? (normalized as unknown[]).map(String) : [];
  }

  // Directory/file resolution keys off the YAML `name` field, never the folder
  // or file basename (which may carry an NN- ordering prefix). Folder names on
  // disk are arbitrary; only `name` is authoritative — mirrors the services
  // graph.ts / gen-manifest.mjs behaviour.
  function findChildDir(parentDir: string, name: string, childYaml: string): string | null {
    let entries: string[];
    try { entries = fs.readdirSync(parentDir); } catch { return null; }
    for (const e of entries) {
      const dir = path.join(parentDir, e);
      try { if (!fs.statSync(dir).isDirectory()) continue; } catch { continue; }
      const yamlPath = path.join(dir, childYaml);
      if (!fs.existsSync(yamlPath)) continue;
      if (readYaml(yamlPath)['name'] === name) return dir;
    }
    return null;
  }

  function findChildFile(dir: string, name: string): string | null {
    let entries: string[];
    try { entries = fs.readdirSync(dir); } catch { return null; }
    for (const e of entries) {
      if (!e.endsWith('.yaml') || STRUCTURAL_YAML_FILES.has(e)) continue;
      if (readYaml(path.join(dir, e))['name'] === name) return path.join(dir, e);
    }
    return null;
  }

  function str(obj: Record<string, unknown>, key: string, fb: string): string {
    const v = obj[key]; return typeof v === 'string' ? v : fb;
  }

  function strArr(obj: Record<string, unknown>, key: string): string[] {
    const v = obj[key]; return Array.isArray(v) ? v.map(String) : [];
  }

  function readLabelFields(data: Record<string, unknown>): EntityLabelFields {
    return {
      ...(typeof data['label'] === 'string' ? { label: data['label'] } : {}),
      ...('labels' in data ? { hasLabelsBlock: true } : {}),
    };
  }

  function readClaimLabel(data: Record<string, unknown>): ClaimLabelFields {
    return typeof data['claim-label'] === 'string' ? { claimLabel: data['claim-label'] } : {};
  }

  function parseLogo(raw: unknown): { src: string; alt: string } | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    return { src: str(obj, 'src', ''), alt: str(obj, 'alt', '') };
  }

  // ─── Term / Reference / Block loading ────────────────────────────────────────

  function sortTermsByFirstOccurrence(terms: Term[], text: string): Term[] {
    const masked = maskFormulas(text);
    const pos = (name: string): number => {
      const m = new RegExp(`\\[\\[${name}\\]\\]`).exec(masked);
      return m !== null ? m.index : Infinity;
    };
    return [...terms].sort((a, b) => pos(a.name) - pos(b.name));
  }

  // A term the site build would reject fails the file, as the build does, so the
  // entity isn't loaded and a save can't write the map without it.
  function loadTerms(rawMap: unknown, parent: Definition | Theorem | Proof | Remark): Term[] {
    const { terms, errors } = readTerms(rawMap, parent.locale, termCases);
    if (errors.length > 0) throw new Error(errors.join('; '));
    return Object.entries(terms ?? {}).map(([key, read]) => {
      const id = genId();
      const term: Term = {
        id, name: key, slug: read.slug ?? '', display: typeof read.display === 'string' ? read.display : '',
        default: read.default, variants: read.variants, parent,
      };
      reg(id, term);
      return term;
    });
  }

  // A target is a STRING now — a fully qualified name or a URL. The object guard
  // this used to have silently dropped every one of them.
  //
  // A target that is present but NOT a string is content this editor cannot read:
  // a composite target from before the path migration. It is flagged rather than
  // skipped, so that saving the file is refused instead of quietly deleting it.
  function enqueueTarget(rawTarget: unknown, set: (r: RefTarget) => void): void {
    if (rawTarget === undefined || rawTarget === null) return;
    if (typeof rawTarget !== 'string' || !rawTarget.trim()) {
      set({ type: 'unreadable', target: '' });
      return;
    }
    pending.push({ set, raw: rawTarget });
  }

  // Read with the site build's reader from the file as YAML parses it, before
  // normalizeStrings, so the items, the texts their tokens sit in and the order are
  // the ones the site reads. Each item is then put into the tokens that cite it in
  // `data`, the parsed file the blocks are loaded from.
  function loadReferences(filePath: string, kind: ReferenceFileKind, parent: RefParent, data: Record<string, unknown>): FileReferences {
    const source = fs.readFileSync(filePath, 'utf-8');
    const parsed = yaml.load(source);
    const file = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    const list = file['references'];
    const isDictionary = list !== null && typeof list === 'object' && !Array.isArray(list);
    const problems = templates
      ? readReferences(list, { locale: parent.locale, templates: { [parent.locale]: templates }, texts: fileReferenceTexts(file, kind) }).errors
      : [];
    if (Array.isArray(list)) holdReferences(data, kind, list);
    return { saved: Array.isArray(list) ? list : [], source: referencesSection(source), isDictionary, problems };
  }

  function loadBlocks(rawList: unknown, parent: BlockParent): ContentBlock[] {
    if (!Array.isArray(rawList)) return [];
    const result: ContentBlock[] = [];
    for (const rawBlock of rawList) {
      if (!rawBlock || typeof rawBlock !== 'object' || Array.isArray(rawBlock)) continue;
      const b = rawBlock as Record<string, unknown>;
      const blockType = str(b, 'type', '');
      const context   = b['context'] === 'web' ? ('web' as const)
                      : b['context'] === 'latex' ? ('latex' as const)
                      : undefined;
      const id = genId();
      let block: ContentBlock | null = null;

      switch (blockType) {
        case 'narrative':
          block = { id, blockType: 'narrative', content: str(b, 'content', ''), context, parent }; break;
        case 'formula':
          block = { id, blockType: 'formula', leadIn: b['lead-in'] as string | undefined, content: str(b, 'content', ''), leadOut: b['lead-out'] as string | undefined, context, parent }; break;
        case 'figure': {
          const sr = b['self-reference'];
          block = {
            id, blockType: 'figure',
            leadIn: b['lead-in'] as string | undefined,
            src: str(b, 'src', ''),
            alt: b['alt'] as string | undefined,
            caption: b['caption'] as string | undefined,
            size: ['small', 'medium', 'large'].includes(b['size'] as string) ? b['size'] as 'small' | 'medium' | 'large' : undefined,
            selfReference: sr && typeof sr === 'object' && !Array.isArray(sr)
              ? { display: str(sr as Record<string, unknown>, 'display', '') } : undefined,
            context, parent,
          }; break;
        }
        case 'ordered-list':
          block = { id, blockType: 'ordered-list', leadIn: b['lead-in'] as string | undefined, items: Array.isArray(b['items']) ? b['items'].map(String) : [], context, parent }; break;
        case 'unordered-list':
          block = { id, blockType: 'unordered-list', leadIn: b['lead-in'] as string | undefined, items: Array.isArray(b['items']) ? b['items'].map(String) : [], context, parent }; break;
        case 'typewriter':
          block = { id, blockType: 'typewriter', leadIn: b['lead-in'] as string | undefined, rows: Array.isArray(b['rows']) ? b['rows'].map(String) : [], context, parent }; break;
        case 'quote':
          block = { id, blockType: 'quote', leadIn: b['lead-in'] as string | undefined, quote: str(b, 'quote', ''), author: b['author'] as string | undefined, context, parent }; break;
        case 'subsection': {
          const sub: SubsectionBlock = { id, blockType: 'subsection', title: str(b, 'title', ''), blocks: [], context, parent };
          sub.blocks = loadBlocks(b['blocks'], sub);
          block = sub; break;
        }
        case 'details': {
          const det: DetailsBlock = { id, blockType: 'details', title: b['title'] as string | undefined, blocks: [], context, parent };
          det.blocks = loadBlocks(b['blocks'], det);
          block = det; break;
        }
        case 'embed': {
          const emb: EmbedBlock = {
            id, blockType: 'embed',
            target: { type: 'external', target: '' },
            context, parent,
            ...(typeof b['show-title'] === 'boolean' ? { showTitle: b['show-title'] as boolean } : {}),
          };
          enqueueTarget(b['target'], r => { emb.target = r; });
          block = emb; break;
        }
        case 'claim':
          block = { id, blockType: 'claim', name: str(b, 'name', id), slug: str(b, 'slug', ''), content: str(b, 'content', ''), formula: b['formula'] as string | undefined, context, parent }; break;
        default: continue;
      }

      reg(id, block);
      result.push(block);
    }
    return result;
  }

  // ─── Books ───────────────────────────────────────────────────────────────────

  function loadBooks(booksDir: string): Book[] {
    let names: string[];
    try { names = readYamlArray(path.join(booksDir, 'episodes.yaml')); } catch { return []; }
    return names.map(n => loadBook(booksDir, n)).filter((b): b is Book => b !== null);
  }

  function loadBook(booksDir: string, bookName: string): Book | null {
    const bookDir  = path.join(booksDir, bookName);
    const bookYaml = path.join(bookDir, 'book.yaml');
    const bookFqn  = fqnJoin('', 'book', bookName);
    try {
      const data = readYaml(bookYaml);
      if (localeOf(data) !== locale) return null; // book (and its subtree) belongs to another locale
      const id   = genId();
      const book: Book = {
        id, filePath: bookYaml, type: 'book',
        name: bookName, title: str(data, 'title', bookName), locale: localeOf(data),
        logo: parseLogo(data['logo']), parts: [],
      };
      registerFile(id, bookYaml); reg(id, book); regRef(bookKey(bookName), id);
      book.parts = strArr(data, 'parts')
        .map(p => loadPart(bookDir, p, bookName, book, bookFqn))
        .filter((p): p is Part => p !== null);
      return book;
    } catch (err) {
      problem(`book '${bookName}' in episodes.yaml could not be loaded from ${bookYaml}: ${failure(err)}`, { kind: 'all' });
      return null;
    }
  }

  function loadPart(bookDir: string, partName: string, bookName: string, book: Book, bookFqn: string): Part | null {
    const bookScope: NumberingScope = { kind: 'book', fqn: bookFqn };
    let partDir: string | null;
    try { partDir = findChildDir(bookDir, partName, 'part.yaml'); } catch (err) {
      problem(`part '${partName}' of book '${bookName}' could not be found: ${failure(err)}`, bookScope);
      return null;
    }
    if (!partDir) {
      problem(`${path.join(bookDir, 'book.yaml')} lists part '${partName}', but no part.yaml under ${bookDir} has that name`, bookScope);
      return null;
    }
    const partYaml = path.join(partDir, 'part.yaml');
    try {
      const data = readYaml(partYaml);
      const id   = genId();
      const part: Part = {
        id, filePath: partYaml, type: 'part',
        name: partName, title: str(data, 'title', partName), locale: localeOf(data),
        chapters: [], book,
      };
      registerFile(id, partYaml); reg(id, part); regRef(partKey(bookName, partName), id);
      part.chapters = strArr(data, 'chapters')
        .map(c => loadChapter(partYaml, c, partName, bookName, part, bookFqn))
        .filter((c): c is Chapter => c !== null);
      return part;
    } catch (err) {
      problem(`part '${partName}' could not be loaded from ${partYaml}: ${failure(err)}`, bookScope);
      return null;
    }
  }

  function loadChapter(
    partYaml: string, chapterName: string, partName: string, bookName: string, part: Part, bookFqn: string,
  ): Chapter | null {
    const partDir = path.dirname(partYaml);
    const bookScope: NumberingScope = { kind: 'book', fqn: bookFqn };
    let chapterDir: string | null;
    try { chapterDir = findChildDir(partDir, chapterName, 'chapter.yaml'); } catch (err) {
      problem(`chapter '${chapterName}' listed in ${partYaml} could not be found: ${failure(err)}`, bookScope);
      return null;
    }
    if (!chapterDir) {
      problem(`${partYaml} lists chapter '${chapterName}', but no chapter.yaml under ${partDir} has that name`, bookScope);
      return null;
    }
    const chapterYaml = path.join(chapterDir, 'chapter.yaml');
    const chapterScope: NumberingScope = { kind: 'chapter', fqn: fqnJoin(bookFqn, 'chapter', chapterName) };
    try {
      const data = readYaml(chapterYaml);
      const id   = genId();
      const chapter: Chapter = {
        id, filePath: chapterYaml, type: 'chapter',
        name: chapterName, title: str(data, 'title', chapterName), locale: localeOf(data),
        thumbnail: parseLogo(data['thumbnail']),
        references: noReferences(), abstract: [], prerequisiteWarning: [],
        prologue: [], sections: [], epilogue: [], part,
      };
      registerFile(id, chapterYaml); reg(id, chapter); regRef(chapterKey(bookName, partName, chapterName), id);
      chapter.references          = loadReferences(chapterYaml, 'chapter', chapter, data);
      chapter.abstract            = loadBlocks(data['abstract'], chapter);
      chapter.prerequisiteWarning = loadBlocks(data['prerequisite-warning'], chapter);
      chapter.prologue            = loadBlocks(data['prologue'], chapter);
      chapter.epilogue            = loadBlocks(data['epilogue'], chapter);
      chapter.sections = strArr(data, 'sections')
        .map(s => loadSection(chapterYaml, s, chapter, chapterScope, sectionKey(bookName, partName, chapterName, s)))
        .filter((s): s is Section => s !== null);
      return chapter;
    } catch (err) {
      problem(`chapter '${chapterName}' could not be loaded from ${chapterYaml}: ${failure(err)}`, bookScope);
      return null;
    }
  }

  // A section of a chapter or of a standalone item: a sibling file of `chapterYaml`,
  // the parent's own file, found by its `name`.
  function loadSection(
    chapterYaml: string, sectionName: string, chapter: Chapter | Standalone, chapterScope: NumberingScope, key: string,
  ): Section | null {
    const chapterDir = path.dirname(chapterYaml);
    let sectionFile: string | null;
    try { sectionFile = findChildFile(chapterDir, sectionName); } catch (err) {
      problem(`section '${sectionName}' listed in ${chapterYaml} could not be found: ${failure(err)}`, chapterScope);
      return null;
    }
    if (!sectionFile) {
      problem(`${chapterYaml} lists section '${sectionName}', but no section file in ${chapterDir} has that name`, chapterScope);
      return null;
    }
    try {
      const data = readYaml(sectionFile);
      // The site refuses a standalone item's section in another locale.
      if (chapter.type !== 'chapter' && localeOf(data) !== chapter.locale) {
        throw new Error(`it is in locale '${localeOf(data)}', but its ${chapter.type} is in '${chapter.locale}'. A section has its ${chapter.type}'s locale`);
      }
      const id   = genId();
      const section: Section = {
        id, filePath: sectionFile, type: 'section',
        name: sectionName, title: str(data, 'title', sectionName), locale: localeOf(data),
        references: noReferences(), body: [], chapter,
      };
      registerFile(id, sectionFile); reg(id, section); regRef(key, id);
      section.references = loadReferences(sectionFile, 'section', section, data);
      section.body       = loadBlocks(data['body'], section);
      return section;
    } catch (err) {
      problem(`section '${sectionName}' could not be loaded from ${sectionFile}: ${failure(err)}`, chapterScope);
      return null;
    }
  }

  // ─── Standalone items ─────────────────────────────────────────────────────────

  // Found by directory scan, as the site finds them: `{dir}/{folder}/{kind}.yaml`
  // for each kind, with no ordering file. Items of other locales are skipped, and
  // each kind's items are sorted by title, the order the sidebar shows them in.
  function loadStandalones(): Standalone[] {
    const items: Standalone[] = [];
    for (const kind of STANDALONE_KINDS) {
      const kindDir = path.join(contentRoot, STANDALONE_DIRS[kind]);
      let entries: string[];
      try { entries = fs.readdirSync(kindDir); } catch { continue; }
      const ofKind: Standalone[] = [];
      for (const entry of entries.sort()) {
        const itemYaml = path.join(kindDir, entry, `${kind}.yaml`);
        if (!fs.existsSync(itemYaml)) continue;
        const item = loadStandalone(kind, itemYaml, entry);
        if (item) ofKind.push(item);
      }
      ofKind.sort((a, b) => a.title.localeCompare(b.title, locale));
      items.push(...ofKind);
    }
    return items;
  }

  function loadStandalone(kind: StandaloneKind, itemYaml: string, folder: string): Standalone | null {
    try {
      const data = readYaml(itemYaml);
      if (localeOf(data) !== locale) return null;
      const name = str(data, 'name', folder);
      const fqn  = fqnJoin('', kind, name);
      const id   = genId();
      const item: Standalone = {
        id, filePath: itemYaml, type: kind,
        name, title: str(data, 'title', name), locale: localeOf(data),
        references: noReferences(), abstract: [], prologue: [], sections: [], epilogue: [],
      };
      registerFile(id, itemYaml); reg(id, item); regRef(`/${STANDALONE_DIRS[kind]}/${name}`, id);
      item.references = loadReferences(itemYaml, 'standalone', item, data);
      item.abstract   = loadBlocks(data['abstract'], item);
      item.prologue   = loadBlocks(data['prologue'], item);
      item.epilogue   = loadBlocks(data['epilogue'], item);
      const scope: NumberingScope = { kind: 'standalone', fqn };
      item.sections = strArr(data, 'sections')
        .map(s => loadSection(itemYaml, s, item, scope, `/${STANDALONE_DIRS[kind]}/${name}/${s}`))
        .filter((s): s is Section => s !== null);
      return item;
    } catch (err) {
      // No scope: nothing numbers a standalone item, so a missing one changes no number.
      problem(`${kind} '${folder}' could not be loaded from ${itemYaml}: ${failure(err)}`);
      return null;
    }
  }

  // ─── Knowledge base ───────────────────────────────────────────────────────────

  function loadKnowledgeBase(kbDir: string): Namespace[] {
    let entries: string[];
    try { entries = fs.readdirSync(kbDir); } catch { return []; }
    return entries
      .filter(e => { try { return fs.statSync(path.join(kbDir, e)).isDirectory(); } catch { return false; } })
      .map(e => loadNamespace(path.join(kbDir, e), null, ''))
      .filter((n): n is Namespace => n !== null);
  }

  const ENTITY_FOLDERS = ['definitions', 'theorems', 'proofs', 'remarks'] as const;

  function loadNamespace(nsDir: string, parentNs: Namespace | null, parentNsPath: string): Namespace | null {
    try {
      const nsYaml = path.join(nsDir, 'namespace.yaml');
      let name     = path.basename(nsDir).replace(/^\d+-/, '');
      let title    = name;
      let nsFilePath: string | null = null;
      // Fileless (purely structural) namespaces adopt the active locale; a
      // file-backed one takes its own `locale` (default locale if unset).
      let nsLocale = locale;

      if (fs.existsSync(nsYaml)) {
        try {
          const data = readYaml(nsYaml);
          name       = str(data, 'name', name);
          title      = str(data, 'title', name);
          nsFilePath = nsYaml;
          nsLocale   = localeOf(data);
        } catch { /* keep defaults */ }
      }

      // A file-backed namespace in another locale is not part of this model —
      // skip its whole subtree.
      if (nsFilePath && nsLocale !== locale) return null;

      const nsPath = `${parentNsPath}/${name}`;
      const id     = genId();
      const ns: Namespace = {
        id, filePath: nsFilePath, type: 'namespace',
        name, title, locale: nsLocale,
        subNamespaces: [], definitions: [], theorems: [], proofs: [], remarks: [],
        parent: parentNs,
      };
      reg(id, ns);
      if (nsFilePath) registerFile(id, nsFilePath);

      const lists: EntityLists = { defs: [], thms: [], proofs: [], remarks: [] };

      for (const folder of ENTITY_FOLDERS) {
        const folderPath = path.join(nsDir, folder);
        if (!fs.existsSync(folderPath)) continue;
        let files: string[];
        try { files = fs.readdirSync(folderPath).filter(f => f.endsWith('.yaml')); } catch { continue; }
        for (const f of files) {
          const entity = loadEntity(path.join(folderPath, f), folder, nsPath, ns);
          if (!entity) continue;
          if (folder === 'definitions') { lists.defs.push(entity as Definition);   ns.definitions.push(entity as Definition); }
          if (folder === 'theorems')    { lists.thms.push(entity as Theorem);      ns.theorems.push(entity as Theorem); }
          if (folder === 'proofs')      { lists.proofs.push(entity as Proof);      ns.proofs.push(entity as Proof); }
          if (folder === 'remarks')     { lists.remarks.push(entity as Remark);    ns.remarks.push(entity as Remark); }
        }
      }

      entityListsByNs.set(nsPath, lists);

      let entries: string[];
      try { entries = fs.readdirSync(nsDir); } catch { entries = []; }
      for (const entry of entries) {
        if (ENTITY_FOLDERS.includes(entry as typeof ENTITY_FOLDERS[number])) continue;
        if (entry.endsWith('.yaml')) continue;
        const entryPath = path.join(nsDir, entry);
        try { if (!fs.statSync(entryPath).isDirectory()) continue; } catch { continue; }
        const sub = loadNamespace(entryPath, ns, nsPath);
        if (sub) ns.subNamespaces.push(sub);
      }

      if (!nsFilePath && !ns.subNamespaces.length
          && !lists.defs.length && !lists.thms.length
          && !lists.proofs.length && !lists.remarks.length) {
        return null;
      }
      return ns;
    } catch { return null; }
  }

  function loadEntity(
    filePath: string,
    folder: typeof ENTITY_FOLDERS[number],
    nsPath: string,
    namespace: Namespace,
  ): Definition | Theorem | Proof | Remark | null {
    try {
      const data = readYaml(filePath);
      if (localeOf(data) !== locale) return null; // entity belongs to another locale
      const name = str(data, 'name', path.basename(filePath, '.yaml').replace(/^\d+-/, ''));
      const id   = genId();
      const key  = entityKey(nsPath, name);

      if (folder === 'definitions') {
        const def: Definition = {
          id, filePath, type: 'definition', name, namespacePath: nsPath, locale: localeOf(data),
          title: data['title'] as string | undefined,
          ...readLabelFields(data),
          ...readClaimLabel(data),
          terms: [], references: noReferences(), body: [], remarks: [], namespace,
        };
        def.terms      = loadTerms(data['terms'], def);
        registerFile(id, filePath); reg(id, def); regRef(key, id);
        def.references = loadReferences(filePath, 'entity', def, data);
        def.body       = loadBlocks(data['body'], def);
        const defText  = collectBlockText(def.body);
        def.terms      = sortTermsByFirstOccurrence(def.terms, defText);
        remarkNames.set(id, strArr(data, 'remarks'));
        return def;
      }

      if (folder === 'theorems') {
        const thm: Theorem = {
          id, filePath, type: 'theorem', name, namespacePath: nsPath, locale: localeOf(data),
          title: data['title'] as string | undefined,
          ...readLabelFields(data),
          ...readClaimLabel(data),
          terms: [], references: noReferences(), body: [], proofs: [], remarks: [], namespace,
        };
        thm.terms      = loadTerms(data['terms'], thm);
        registerFile(id, filePath); reg(id, thm); regRef(key, id);
        thm.references = loadReferences(filePath, 'entity', thm, data);
        thm.body       = loadBlocks(data['body'], thm);
        const thmText  = collectBlockText(thm.body);
        thm.terms      = sortTermsByFirstOccurrence(thm.terms, thmText);
        proofNames.set(id, strArr(data, 'proofs'));
        remarkNames.set(id, strArr(data, 'remarks'));
        return thm;
      }

      if (folder === 'proofs') {
        const proof: Proof = {
          id, filePath, type: 'proof', name, namespacePath: nsPath, locale: localeOf(data),
          ...readLabelFields(data),
          terms: [], references: noReferences(), body: [], remarks: [], namespace,
        };
        proof.terms      = loadTerms(data['terms'], proof);
        registerFile(id, filePath); reg(id, proof); regRef(key, id);
        proof.references = loadReferences(filePath, 'entity', proof, data);
        proof.body       = loadBlocks(data['body'], proof);
        proof.terms      = sortTermsByFirstOccurrence(proof.terms, collectBlockText(proof.body));
        remarkNames.set(id, strArr(data, 'remarks'));
        return proof;
      }

      // remarks
      const rem: Remark = {
        id, filePath, type: 'remark', name, namespacePath: nsPath, locale: localeOf(data),
        ...readLabelFields(data),
        ...readClaimLabel(data),
        terms: [], references: noReferences(), body: [], namespace,
      };
      rem.terms      = loadTerms(data['terms'], rem);
      registerFile(id, filePath); reg(id, rem); regRef(key, id);
      rem.references = loadReferences(filePath, 'entity', rem, data);
      rem.body       = loadBlocks(data['body'], rem);
      const remText  = collectBlockText(rem.body);
      rem.terms      = sortTermsByFirstOccurrence(rem.terms, remText);
      return rem;
    } catch (err) {
      problem(`${filePath} could not be loaded: ${failure(err)}`);
      return null;
    }
  }

  // ─── Pass 1 execution ─────────────────────────────────────────────────────────

  const books = loadBooks(path.join(contentRoot, 'books'));
  const kb    = loadKnowledgeBase(path.join(contentRoot, 'knowledge-base'));
  const standalones = loadStandalones();

  // ─── Pass 2 — resolve entity links and reference targets ─────────────────────

  for (const [, lists] of entityListsByNs) {
    const remarkByName = new Map(lists.remarks.map(r => [r.name, r]));
    const proofByName  = new Map(lists.proofs.map(p => [p.name, p]));

    // An owner can only list a proof or remark of its own namespace here, where the
    // site looks across the knowledge base, so a name that isn't found is reported:
    // the site would attach it, or fail the build.
    const owned = <T extends { name: string }>(owner: Definition | Theorem | Proof, listed: string[], byName: Map<string, T>, container: string): T[] =>
      listed.flatMap(name => {
        const found = byName.get(name);
        if (!found) problem(`${owner.filePath} lists '${name}' in ${container}, but its namespace has no ${container === 'proofs' ? 'proof' : 'remark'} of that name`);
        return found ? [found] : [];
      });
    for (const def of lists.defs) {
      def.remarks = owned(def, remarkNames.get(def.id) ?? [], remarkByName, 'remarks');
    }
    for (const thm of lists.thms) {
      thm.proofs  = owned(thm, proofNames.get(thm.id)  ?? [], proofByName, 'proofs');
      thm.remarks = owned(thm, remarkNames.get(thm.id) ?? [], remarkByName, 'remarks');
    }
    for (const proof of lists.proofs) {
      proof.remarks = owned(proof, remarkNames.get(proof.id) ?? [], remarkByName, 'remarks');
    }
  }

  // Root indexes for target resolution. Definitions and theorems are addressed
  // flat (their names are unique per type), so a name index is all the walk needs
  // to start from; everything else is reached by stepping down from them.
  const defsByName = new Map<string, Definition>();
  const thmsByName = new Map<string, Theorem>();
  for (const [, lists] of entityListsByNs) {
    for (const d of lists.defs) defsByName.set(d.name, d);
    for (const t of lists.thms) thmsByName.set(t.name, t);
  }

  for (const { set, raw } of pending) {
    set(resolveTarget(raw, { books, standalones, defsByName, thmsByName }));
  }

  return { books, kb, standalones, idToFilePath, filePathToId, idToObject, problems };
}

// ─── Reference target resolution (Pass 2) ────────────────────────────────────

/**
 * Resolve a reference target string.
 *
 * A target is now a single string: a URL, or a fully qualified name like
 * `theorems.{t}.proofs.{p}.terms.{x}`. Resolution WALKS the loaded object graph
 * step by step rather than looking up a flat key, which is stricter for free — a
 * path naming a proof that is not actually that theorem's proof fails to resolve
 * instead of quietly finding the proof anyway.
 *
 * Runs in Pass 2, after ownership is wired, which is what makes the walk possible.
 *
 * Anything well-formed that this editor does not offer as a target, a book or a
 * part, or that the loaded content lacks, comes back as `unresolved` WITH its path
 * intact, so the writer can put it back untouched. Returning an empty external
 * instead is what used to delete those targets on save.
 */
function resolveTarget(
  raw: unknown,
  roots: {
    books: Book[]
    standalones: Standalone[]
    defsByName: Map<string, Definition>
    thmsByName: Map<string, Theorem>
  },
): RefTarget {
  if (typeof raw !== 'string') return { type: 'external', target: '' };
  const target = raw.trim();
  if (isExternalTarget(target)) return { type: 'external', target };

  const steps = fqnSteps(target);
  if (!steps) return { type: 'unresolved', target: '', fqn: target };

  const unresolved: RefTarget = { type: 'unresolved', target: '', fqn: target };
  const found = (type: RefTargetType, id: unknown): RefTarget =>
    typeof id === 'string' && id
      ? { type, target: id, fqn: target }
      : unresolved;

  // Walk from the root. `node` is whatever the previous step resolved to.
  let node: Record<string, unknown> | undefined;
  for (let i = 0; i < steps.length; i++) {
    const { kind, name } = steps[i];
    const last = i === steps.length - 1;

    if (i === 0) {
      if (kind === 'book') {
        node = roots.books.find(b => b.name === name) as unknown as Record<string, unknown>;
      } else if (kind === 'definition') {
        node = roots.defsByName.get(name) as unknown as Record<string, unknown>;
      } else if (kind === 'theorem') {
        node = roots.thmsByName.get(name) as unknown as Record<string, unknown>;
      } else if ((STANDALONE_KINDS as readonly string[]).includes(kind)) {
        node = roots.standalones.find(item => item.type === kind && item.name === name) as unknown as Record<string, unknown>;
      } else {
        return unresolved;
      }
      if (!node) return unresolved;
      if (last) return found(kind as RefTargetType, node['id']);
      continue;
    }

    const child = childOf(node, kind, name);
    if (!child) return unresolved;
    node = child;
    if (last) return found(kind as RefTargetType, node['id']);
  }
  return unresolved;
}

/**
 * The steps of a well-formed path that the content model allows, or null. A path
 * the grammar rejects, such as a claim under a proof, stays `unresolved` with its
 * text kept, so the editor writes it back as authored and the site build reports it.
 */
function fqnSteps(target: string): readonly FqnStep[] | null {
  try {
    return parseFqn(target, 'reference target').steps;
  } catch {
    return null;
  }
}

/** One step down from `node` into its `kind` children, by name. */
function childOf(
  node: Record<string, unknown> | undefined,
  kind: RefTargetKind,
  name: string,
): Record<string, unknown> | undefined {
  if (!node) return undefined;
  const list = (key: string): Record<string, unknown>[] =>
    Array.isArray(node[key]) ? (node[key] as Record<string, unknown>[]) : [];

  switch (kind) {
    case 'part':
      return list('parts').find(p => p['name'] === name);
    // A chapter hangs off its BOOK, not its part: chapter URLs flatten the part
    // out, so a chapter moving between parts must not change how it is referenced.
    case 'chapter':
      return list('parts').flatMap(p => (Array.isArray(p['chapters']) ? p['chapters'] as Record<string, unknown>[] : []))
        .find(c => c['name'] === name);
    case 'section':
      return list('sections').find(sec => sec['name'] === name);
    case 'proof':
      return list('proofs').find(pf => pf['name'] === name);
    case 'remark':
      return list('remarks').find(r => r['name'] === name);
    case 'term':
      return list('terms').find(t => t['name'] === name);
    case 'claim':
      return claimsOf(node).find(c => c['name'] === name);
    default:
      return undefined;
  }
}

/** Claim blocks in a node's body, including ones nested in subsections/details. */
function claimsOf(node: Record<string, unknown>): Record<string, unknown>[] {
  const walk = (blocks: unknown): Record<string, unknown>[] => {
    if (!Array.isArray(blocks)) return [];
    return blocks.flatMap(b => {
      const block = b as Record<string, unknown>;
      const nested = walk(block['blocks']);
      return block['blockType'] === 'claim' ? [block, ...nested] : nested;
    });
  };
  return walk(node['body']);
}
