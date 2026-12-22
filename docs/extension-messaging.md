# Extension messaging protocol

The extension host and each webview (sidebar panel, editor panels) communicate through VS Code's `postMessage` / `onDidReceiveMessage` API. A thin request/response layer with sequential dispatch sits on top of it.

---

## Transport layer

### Message shapes

All messages are plain JSON objects with a `kind` discriminator.

```
// Webview → extension host
{ kind: 'request', id: string, method: string, params: unknown }

// Extension host → webview (reply)
{ kind: 'response', id: string, result?: unknown, error?: string }

// Extension host → all webviews (push)
{ kind: 'notification', method: string, params: unknown }
```

### Dispatch rules

- Requests are **serialised** on the server side: the `MessageServer` maintains a queue and processes one request at a time (a new request is only started after the previous handler resolves/rejects). This prevents concurrent mutation of the in-memory content cache.
- Each editor panel webview has its own `vscode.Webview` instance registered with `MessageServer.registerWebview()`. The sidebar webview is registered separately by `SidebarProvider`.
- Notifications sent via `MessageServer.notify()` are broadcast to **all** currently registered webviews. `PanelManager.notifyPanel()` sends one to a single editor panel, which `termFormRequested` uses.
- The client (`MessageClient`) generates monotonically increasing numeric IDs per webview instance; IDs are not globally unique across webviews.

### Implementation files

| File | Role |
|---|---|
| `extension/src/protocol/types.ts` | Shared TypeScript interfaces for the three message shapes |
| `extension/src/protocol/messageServer.ts` | Extension-host side: registers webviews, dispatches requests, sends notifications |
| `extension/src/views/termFormRequests.ts` | Extension-host side: holds "Add this form" requests until the owner's panel is ready |
| `extension/media/src/shared/messageClient.ts` | Webview side: sends requests, resolves pending promises, routes notifications |
| `extension/media/src/shared/clientContext.ts` | React context that exposes `MessageClient` to components via `useClient()` |

---

## Requests

Webviews call `client.request<T>(method, params?)` which returns a `Promise<T>` that resolves with `result` or rejects with an `Error` built from `error`.

### `getContentTree`

**Direction:** sidebar → extension host  
**Caller:** `App.tsx` on mount and on `refresh` notification  
**Params:** *(none)*  
**Result:** `ContentTreeData`

```typescript
interface ContentTreeData {
  books:      ContentTreeItem[];   // book → part → chapter → section hierarchy
  kb:         ContentTreeItem[];   // namespace tree with definitions / theorems / proofs / remarks
  standalones: ContentTreeItem[];  // one group per standalone kind that has items, see below
  selectedId: string | null;       // currently selected object ID, from extension host state
}

interface ContentTreeItem {
  id:          string;
  type:        NodeType | 'group' | 'term' | 'claim';
  label:       string;
  isFileBacked: boolean;           // false for inline items (terms, claims, groups)
  children:    ContentTreeItem[];
}
```

`standalones` holds a `group` for each of `article`, `newsletter`, `page` and `landing`, in that order, labelled Articles, Newsletters, Pages and Landing pages, and only for a kind with items in the loaded locale. A group's children are its items, sorted by title, each with its sections. The loader finds them the way the site's graph does: by scanning `articles/`, `newsletter/`, `pages/` and `landing/` under the content root for `{folder}/{kind}.yaml`, with no ordering file. The sidebar shows the groups after Books and Knowledge Base.

---

### `selectContentObject`

**Direction:** any webview → extension host  
**Caller:** `TreeNodeView.tsx` on single-click (preview) and double-click (permanent); an editor panel when it opens a target, from an embed's Open or the reference popup's ↗ (`useTargetSelection.ts`)  
**Params:** `{ id: string; permanent?: boolean; openedFrom?: string }` — the model ID of the object to select; `permanent` promotes the panel out of preview mode; `openedFrom` is the ID of the panel that opens the object as a target  
**Result:** `{}` (opens or focuses the editor panel as a side-effect)

The extension host:
1. Resolves the file-backed entity: if `id` is not in `idToFilePath`, walks the parent chain via `findFileBacked()` to find the nearest file-backed ancestor.
2. If `openedFrom` names another panel than the one the object opens in, promotes that panel out of preview first (`PanelManager.promote()`), so the target's panel opens beside it instead of replacing it. The target's panel opens as a preview itself.
3. Opens or reveals the editor panel via `PanelManager.open()`. New panels always open as native VS Code preview tabs (italic tab title, `Tab.isPreview = true`). If there is already a different preview panel open, it is closed first.
4. If `permanent` is `true`, immediately calls `PanelManager.promote()` to pin the tab (non-italic).
5. If `id` differs from the current `selectedId`: stores `selectedId = id` and broadcasts a `contentObjectSelected` notification with the `id` to all webviews.
6. If the same `id` is re-selected: only reveals the panel — no broadcast.

---

### `getContentObject`

**Direction:** editor panel → extension host  
**Caller:** `NodeView.tsx` on mount and on `refresh` notification  
**Params:** `{ id: string }` — the model ID embedded in the panel's `data-node-id` attribute  
**Result:** `{ contentObject: ContentObjectData, targetObjects: Record<string, ContentTargetObject> }`

```typescript
// Common base
interface ContentObjectBase {
  id:         string;
  name:       string;
  title?:     string;
  selectedId: string | null;   // currently selected object ID, from extension host state
  hasReferencesDictionary?: boolean;   // the file still has the old keyed `references` dictionary; saving it is refused
}

// definition | theorem | proof | remark — carry the entity's label variant
interface ContentEntityLabelFields {
  locale:              string;
  label?:              string;             // a variant key from the label registry; absent = the type's default
  hasLabelsBlock?:     boolean;            // the file still has a legacy `labels` block; saving it is refused
  labelVariants?:      EntityTypeLabels;   // this locale's variants for the entity's type, from the registry
  labelRegistryError?: string;             // set when the registry could not be read; names the path and setting
}

interface EntityTypeLabels {
  default:  string;
  variants: { key: string; canonical: string }[];   // in registry order
}

// definition | theorem | remark — carry the noun of the entity's claims; a proof holds no claims
interface ContentClaimLabelFields {
  claimLabel?:         string;             // the file's `claim-label`, a `claim` variant key; absent = the claim default
  claimLabelVariants?: EntityTypeLabels;   // this locale's `claim` variants, from the registry
}

// definition | theorem | proof | remark — have terms
interface ContentDefinitionData extends ContentObjectBase, ContentEntityLabelFields, ContentClaimLabelFields {
  type: 'definition';
  namespacePath: string;
  terms:      ContentTerm[];
  body:       ContentBlock[];
}
// (theorem and remark follow the same shape with type: 'theorem' | 'remark')

// proof — terms but no claim label
interface ContentProofData extends ContentObjectBase, ContentEntityLabelFields {
  type: 'proof';
  namespacePath: string;
  terms:      ContentTerm[];
  body:       ContentBlock[];
}

// chapter — no body, four named block arrays
interface ContentChapterData extends ContentObjectBase {
  type: 'chapter';
  abstract:            ContentBlock[];
  prerequisiteWarning: ContentBlock[];
  prologue:            ContentBlock[];
  epilogue:            ContentBlock[];
}

// section — like proof but no namespacePath
interface ContentSectionData extends ContentObjectBase {
  type: 'section';
  body:       ContentBlock[];
  standalone?: StandaloneKind;   // the kind of the standalone item it belongs to; absent in a chapter
}

// article | newsletter | page | landing — a chapter's fields without the prerequisite warning
interface ContentStandaloneData extends ContentObjectBase {
  type: StandaloneKind;          // 'article' | 'newsletter' | 'page' | 'landing'
  abstract:            ContentBlock[];
  prologue:            ContentBlock[];
  epilogue:            ContentBlock[];
}

interface ContentTerm {
  id:       string;
  name:     string;   // the map key in YAML; English, the id references resolve against
  slug:     string;   // the localized anchor segment; '' when the file has none
  display:  string;
  default:  string;   // the key of the variant that is the term's canonical form
  variants: Record<string, TermVariant>;   // in file order
}

// `TermVariant` and `InflectedForm` from @youproof.org/content-model. The term's
// canonical form is its default variant's `canonical`, and its synonyms are the
// `canonical` words of the variants marked `synonym: true`, in file order
// (`termCanonical` and `termSynonyms` in src/protocol/termWords.ts).
interface TermVariant {
  canonical: string;
  synonym?:  boolean;
  cases?:    Record<string, InflectedForm>;   // only the cases its references use
}
interface InflectedForm { base: string; suffix?: string; }

// Resolved metadata for each embed target, keyed by targetId
interface ContentTargetObject {
  id:    string;
  type:  string;   // 'definition' | 'theorem' | 'proof' | 'remark' | 'chapter' | 'section' | a StandaloneKind | 'term' | 'claim' | 'external'
  label: string;   // title or name of the target object
  path?: string;   // set only on a sidebar pick, see endSelectTarget
}
```

`ContentBlock` is a discriminated union of 11 block types (see `extension/media/src/shared/types.ts`): `narrative`, `formula`, `claim`, `ordered-list`, `unordered-list`, `typewriter`, `quote`, `figure`, `subsection`, `details`, `embed`.

A content object carries no separate references. Each reference is held in the text, in the token that cites it: on load, the host reads the file's `references` list with the site build's reader (`readReferences` in `@youproof.org/display-templates`) and turns each `[i]` into `[@<payload>]`, where the payload is the item, as YAML parses it, in base64url JSON (`src/protocol/referenceToken.ts`). The text fields travel to the webview and back with these tokens in them, so whatever moves, copies or deletes text does the same to its references. The webview shows each token as one atomic unit, rendered as the site renders it (`media/src/editor/referenceTokens.ts`); the host renders it on request, see [`resolveReferenceTokens`](#resolvereferencetokens). A `[i]` the site doesn't read as a reference, such as one inside `$...$` or in a formula's `content`, stays as it is.

The `terms` arrive as the file has them, with `[[term-key]]` in the text. The panel then holds each term in its text the same way (`media/src/editor/termDraft.ts`): it replaces the first `[[term-key]]` of each key outside `$...$`, in the fields the loader reads terms from, with `[[TERM<hex>]]`, where the payload is the whole `ContentTerm` as upper-case hex of its JSON (`media/src/editor/termToken.ts`). The token still reads as a term marker of the inline grammar, and no term key is upper case, so no file's marker is mistaken for one. A marker whose key has no term gets an empty one; a later marker of the same key stays as written, since a term is inserted once. The draft's `terms` keeps only the terms no marker inserts, and a save writes them back as they are. The webview shows each token as one atomic unit in gold, its `display` with each bold-italic part in brackets, or its word while it has no display (`media/src/editor/termTokens.ts`). So deleting, undoing, cutting and pasting text do the same to the term. A pasted token whose key the file already defines, or one pasted into a field that can't hold a term (a chapter, a section, or a field outside the text), becomes the term's words; a token pasted from another file gets a new `id`. The term is created and edited in the term popup, which `getTermPopupData` serves.

A `claim` carries `name`, `slug`, `content` and an optional `formula`. As on a term, `name` is the English id a reference resolves against and `slug` is the localized anchor segment, `''` when the file has none — legal content, since the site falls back to `name`. A save is refused if a non-empty slug is not lowercase kebab-case, or if two claims (or two terms) on one node resolve to the same anchor.

---

### `resolveReferenceTokens`

**Direction:** editor panel → extension host  
**Caller:** `ReferenceDisplayStore` (`media/src/editor/referenceDisplays.ts`), for the tokens its fields show and the previews the reference popup shows that it has no display for yet, batched per turn, and for all of them again on a `referenceDisplaysChanged` notification  
**Params:** `{ id: string; payloads: string[] }`: the panel's content object, and the payloads of the tokens to render (the part of `[@<payload>]` between `[@` and `]`)  
**Result:** `{ displays: Record<string, ReferenceTokenDisplay> }`, one entry per payload

```typescript
type ReferenceTokenSegment =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; target: string };   // target: the fully qualified name, or the URL of an external target

type ReferenceTokenDisplay =
  | { segments: ReferenceTokenSegment[] }
  | { error: string };
```

The host renders each token as the site renders its reference in a file of the object's locale (`src/content/referenceDisplays.ts`):

1. It decodes the payload and reads the item with the site build's reader (`readReferences`), against the loaded locale's display templates. Anything the reader rejects, such as an unknown template, a target type the template doesn't take or a target count outside its `count`, is the error.
2. It resolves the item with the shared resolution (`resolveReference` in `@youproof.org/display-templates`) against the editor's numbering of the loaded content and the loaded locale's rulesets. For a `display` item, a target the numbering can't vouch for, because content the editor is missing could change its number, is an error instead of a number (`resolveEditorReference` in `src/content/numbering.ts`). A string no rule of a ruleset matches, such as a word no `definite-articles` rule gives an article for, is an error naming the string, the ruleset and the template, and so is a template that applies a ruleset the locale doesn't have, as in the site build.

The rulesets are read from `content/rulesets/{ruleset-name}.{locale}.yaml` with the site build's reader (`readRuleset` in `@youproof.org/display-templates`, called from `readRulesets` in `src/content/rulesets.ts`). Only the loaded locale's files are read, but a file the build would refuse by its name, or one for a locale `locales.json` doesn't configure, is reported whatever its locale. A file with a problem is left out, its problems and the templates that apply a missing ruleset (`checkCollectionRulesets`) are shown in an error pop-up, and the references that need it show the error.

When the label registry couldn't be read, every display is that error. The segments are not capitalized: the webview capitalizes a reference where the site starts a sentence with it, which depends on the text around the token: `src/protocol/referencePlacement.ts` asks the site's `renderedReferences` from `@youproof.org/display-templates`, so a reference at the start of a bold run is capitalized only when the run itself starts a sentence, as on the site.

The webview shows a rendered token in purple, each link segment in brackets, with the link's target in a tooltip once the pointer rests on it for 120 ms (`hoverTip.ts`, which shows any element's `data-tip`; a native `title` takes the browser's own, much longer, delay). A token shows its template name or literal text dimmed while its display is on its way, and in an error state, with the reason in the same tooltip, when the host returns an error, when the token sits where the site reads no reference (inside `$...$` or `^...^`, or in a field such as a formula's `content`), or when its payload can't be decoded. None of this changes what a save refuses.

---

### `resolveSelfReference`

**Direction:** editor panel → extension host  
**Caller:** `useSelfReferenceDisplay` (`media/src/editor/hooks/useSelfReferenceDisplay.ts`), for a figure block's lead-in, whenever the panel's self-reference display of the figure changes, and again on a `referenceDisplaysChanged` notification  
**Params:** `{ id: string; blockId: string; display: string }`: the panel's content object, the figure block, and the self-reference display the panel holds for it, saved or not  
**Result:** `{ display: ReferenceTokenDisplay }`, with each link's `target` empty

The host renders the figure's `[*]` as the site does (`src/content/selfReference.ts`): it numbers the figure `{chapter}.{n}.` among the figures of the first chapter that shows it, in the order the website's `walkFigureBlocks` walks a chapter (prologue, sections, epilogue, into subsections, details and embedded entities), fills the display's `{...}` in with that number, applying the loaded locale's rulesets as `resolveReferenceTokens` does, and splits it at its brackets with `linkSegments`. A figure no chapter shows keeps its display as written, as on the site. It is an error when the display is empty, since the site then shows `[*]` as an error, when a ruleset gives no result for it, and for a figure the loaded content doesn't hold yet, which is numbered once the file is saved.

In the webview a `[*]` the site reads (at the top level or inside bold, not inside `$...$` or `^...^`) is an atomic widget like a reference token, shown with this display and capitalized by the same sentence-start rule. In any field but a figure's lead-in it is in the error state, as the site shows it there. It has no popup. It is saved as the `[*]` it is.

---

### `saveContentObject`

**Direction:** editor panel → extension host  
**Caller:** `NodeView.tsx` on Ctrl+S / Cmd+S  
**Params:** discriminated union on `entityType`

```typescript
// definition | theorem | proof | remark — carry terms
interface SaveDefinitionParams {
  id:         string;
  entityType: 'definition' | 'theorem' | 'proof' | 'remark';
  body:       ContentBlock[];
  terms:      ContentTerm[];
  label?:     string;   // omitted for the type's default, which removes `label` from the file
  claimLabel?: string;  // not on a proof; omitted for the claim default, which removes `claim-label` from the file
}

// section — no terms
interface SaveSectionParams {
  id:         string;
  entityType: 'section';
  body:       ContentBlock[];
}

// chapter — no body, four named block arrays
interface SaveChapterParams {
  id:                  string;
  entityType:          'chapter';
  abstract:            ContentBlock[];
  prerequisiteWarning: ContentBlock[];
  prologue:            ContentBlock[];
  epilogue:            ContentBlock[];
}

// article | newsletter | page | landing — a chapter's block arrays without the prerequisite warning
interface SaveStandaloneParams {
  id:         string;
  entityType: StandaloneKind;
  abstract:   ContentBlock[];
  prologue:   ContentBlock[];
  epilogue:   ContentBlock[];
}
```

An `entityType` that isn't the object's type is refused. A standalone item's metadata (`slug`, `legacy-path`, `published-at`, `cookie-policy-version`, `meta`, `thumbnail`, `excerpt`) isn't modelled; the merge keeps it as the file has it, in the key order the content's standalone files are written in.

**What a standalone item doesn't support.** The site numbers neither embeds nor figures on a standalone page, so the panel of a standalone item, or of one of its sections, offers no Embed in its block menu, shows no Self-reference field on a figure, and shows a `[*]` as an error (`StandaloneContext`, from `standaloneOf` in `media/src/editor/draftFields.ts`). The save of such a file, from the panel or recursive, is refused before anything changes when it holds an `embed` block, a figure `self-reference`, or a `[*]` the site would read in a block's text, nested blocks included, with an error saying which. A file that already has one can't be saved until it is removed in the YAML file.

**Result:** `{}`

The extension host:
1. Looks up the YAML file path from `content.idToFilePath.get(id)`. Refuses the save, before anything in the model or on disk changes, when it leaves out a term of the file that other files' references name: a term none of the sent `terms` has the id or the key of. The error names each such term's default word with the counts `getTermPopupData` gives, in the shape the panel's tooltip uses.
2. Reads the existing YAML from disk and merges the wire blocks back using `blockToYaml` / `mergeBlocks` (which preserves `embed` blocks verbatim from the original YAML, since their target references are runtime-generated IDs that cannot be reconstructed from the wire format).
3. Writes the `references` list from the tokens the text holds, in the order the site reads the text fields (`fileReferenceTexts`), one item per token, and rewrites each token as its index, `[0]` to `[N-1]`. A list that comes out as the file had it is written back byte for byte; any other is written one flow-style item per line. Then it writes the YAML back to disk with `lineWidth: 120`, unless the result holds the same data as the file on disk: then the file keeps its bytes, so a save that changes nothing doesn't rewrap a string folded at another width. Before it sends the save, the panel writes each term token back as `[[term-key]]` and sends as `terms` the terms of the tokens in reading order, then the terms no token holds; it refuses the save itself when two tokens have one key or one is damaged. The `terms` map is written from the terms the panel sent, each as `slug`, `display`, `default` and `variants`, and each variant as `canonical`, `synonym` and `cases`, with `synonym` and `cases` only when the variant has them. A term without a canonical form, or one the site build's term reader (`readTermMap`) would reject, is refused before anything is written. A file that still has a `references` dictionary or a `labels` block is refused before anything is written, and so is a token the site wouldn't read as a reference: one in a field it reads no references from, inside `$...$` or `^...^`, a damaged one, or an index typed as text.
4. Reads the written references back with the site build's reader, against the loaded locale's display templates, and shows what the build would reject.
5. Updates the in-memory model in-place: `updateModelBlocks` patches editable block fields; `updateModelTerms` adds, updates, and removes term entries in the cached model and keeps `idToObject` consistent.
6. Calls `PanelManager.setDirty(id, false)` (internal method) which removes the `●` prefix from the tab title.

---

### `saveRecursively`

**Direction:** sidebar → extension host  
**Caller:** sidebar context menu "Save recursively"  
**Params:** `{ ids: string[] }` — IDs of the nodes to save (the selected node and all its descendants)  
**Result:** `{}`

The extension host:
1. Checks whether any of the given IDs have an open panel with unsaved changes. If so, shows an error message listing the dirty panel titles and returns without saving.
2. Calls `saveFromModel(id, content)` for each id in order, writing each object's current in-memory state to its YAML file.

---

### `openContentObjectFile`

**Direction:** editor panel → extension host  
**Caller:** `NodeView.tsx` "Open YAML file" button  
**Params:** `{ id: string }`  
**Result:** `{}`

The extension host promotes the editor panel out of preview mode and opens the object's YAML file in the VS Code text editor via `vscode.commands.executeCommand('vscode.open', ...)`.

---

### `reloadModel`

**Direction:** sidebar → extension host  
**Caller:** sidebar "Reload" button  
**Params:** *(none)*  
**Result:** same shape as `getContentTree` (`{ books, kb, standalones, selectedId }`)

The extension host:
1. Checks whether any open panel has unsaved changes. If so, shows an error message and returns the current tree without reloading.
2. Closes all open editor panels via `PanelManager.closeAll()`, capturing their file paths.
3. Rereads `locales.json` and `labels.json` from the services checkout (`youproof.servicesRoot`). If `locales.json` is missing or invalid, shows an error message naming its path and the setting, and rejects without loading content; the sidebar shows the error with a Retry button. A bad `labels.json` also shows an error message naming its path, but doesn't stop the reload: entity data then carries `labelRegistryError` instead of `labelVariants`.
4. Resets the content cache via `resetContentCache()` and reloads from disk.
5. Reopens panels for any file path that still exists in the new model, preserving panel order.
6. Restores `selectedId` to the new model ID corresponding to the previously selected file, or falls back to the last reopened panel.

---

### `setContentObjectDirty`

**Direction:** editor panel → extension host  
**Caller:** `NodeView.tsx` on first keystroke  
**Params:** `{ id: string }`  
**Result:** `{}`

Marks the panel tab dirty (prepends `●` to the title) and promotes it out of preview mode (pins the tab). The dirty flag is cleared internally by the extension at the end of a successful `saveContentObject` — no separate message is sent for that direction.

### `getReferenceChoices`

**Direction:** editor panel → extension host  
**Caller:** `ReferencePopupProvider.tsx` (editor panels), when the panel's reference popup opens for the first time, and again when it opens or is open after a `referenceDisplaysChanged` notification  
**Params:** `{ id: string }`: the panel's content object  
**Result:** `ReferenceChoices`

```typescript
interface ReferenceChoices {
  templates: DisplayTemplateChoice[];   // in the collection's order
  targets:   ReferenceTargetChoice[];   // in reading order, an entity followed by its claims and terms, then what nothing embeds
  error?:    string;                    // set, with both lists empty, when references can't be rendered at all
}

interface DisplayTemplateChoice {
  name:    string;
  targets: string[];                          // the target kinds it accepts
  count:   { min: number; max?: number };     // { min: 1, max: 1 } for a single template
  list:    boolean;
  order:   'sorted' | 'authored';             // 'sorted' for a single template
  groupBy?: 'label' | 'parent' | 'type';
  uses:    Record<string, number>;            // uses in the loaded lists, by the kinds of an item's targets, sorted and joined by '+'
  labelCases: string[];                       // the case keys it reads from `target.label` (`templateLabelCases`)
}

interface ReferenceTargetChoice {
  path:   string;     // what an item's `target` holds for it
  kind:   'chapter' | 'section' | StandaloneKind | 'definition' | 'theorem' | 'proof' | 'remark' | 'claim' | 'term';
  id:     string;     // the model id
  label:  string;     // '24.16. Tétel', '23.5.', '23.', a claim's '3.', a term's canonical form, a standalone item's title
  title?: string;     // a chapter's, section's or entity's title; a claim's words without markup
  owner?: string;     // the owner's label, for a claim, a term, a proof and a remark an entity lists; a standalone item's title, for its section
  labelName?: string; // an entity's label variant, capitalized: 'Tétel', 'Lemma'
  position?: number;  // reading order; absent for what nothing embeds
  groups: { type?: string; parent?: string; label?: string };   // the shared `groupKeys`
  ownerId?: string;                // a term's defining entity, the panel that edits its variants
  defaultVariant?: string;         // a term's default variant key
  variants?: TermVariantChoice[];  // a term's variants, in file order
  problem?: string;   // why its number can't be trusted, when missing content could change it
}

interface TermVariantChoice {
  key:       string;
  canonical: string;
  synonym?:  boolean;
  cases:     string[];   // the case keys it defines
  uses:      number;     // the `display` items in the loaded lists that render it, an item without `variant` counting for the default
}
```

The host builds it in `src/content/referenceChoices.ts` from the numbering, the loaded locale's display templates and the label registry, and keeps it until one of them changes, so it is built again after a save, a reload or a change to the collection, which are the times `referenceDisplaysChanged` fires. A target's `path` is the key the editor's numbering and the site's graph use: a proof under its theorem, a remark under the entity that lists it, a chapter under its book, a standalone item at the top (`articles.{a}`, `newsletters.{n}`, `pages.{p}`, `landings.{l}`), a section under its chapter or standalone item, a claim or a term under its entity. A standalone item's sections are numbered within it, `1.`, `2.` and so on, as the shared numbering numbers them; a missing section withholds only those numbers. No template takes a standalone item, so the popup makes a `text` reference to one. For the panel of a page, the result holds only the pages, since the site lets a page reference pages and URLs only; a page's sections aren't held to it, as the site doesn't hold them. The popup's sidebar pick allows the kinds the result holds. A remark that nothing lists has no path the grammar accepts, and a claim inside a subsection or a details block is not numbered by the site, so neither is offered. `uses` on a template and on a variant count the files' `references` lists as they were loaded or last saved. When the label registry couldn't be read, the result is `{ templates: [], targets: [], error }` with the same message `resolveReferenceTokens` gives.

The popup searches a term by its variants' words, the most used first, and a hit picks the term and the variant. It then lists the term templates rendered for that variant, those it renders first, most used first, and preselects `term-label`. A template whose `labelCases` the variant doesn't all define is listed disabled with "Add this form", which closes the popup and passes an `AddTermFormRequest`, `{ termId, termPath, ownerId, variant, caseKey }`, to the panel's `TermFormContext` (`media/src/editor/TermFormProvider.tsx`). When `ownerId`, the term's defining entity, is the panel's own, the panel opens its term popup on the term's token in whichever of its fields holds it, in edit mode, with the variant opened and a new row for the case, its base field focused. Otherwise it sends `requestTermForm`, and the owner's panel opens its term popup the same way once it has the request. The form is saved with the owner's normal save; the editor never writes the other file itself. The item it inserts is `{ display, variant, target }`, with `variant` left out for the default.

---

### `getTermPopupData`

**Direction:** editor panel → extension host  
**Caller:** `TermPopupProvider.tsx` (editor panels), each time the panel's term popup opens, and to keep the counts its fields check a deletion against: when the panel loads, and on every `contentObjectUpdated` and `referenceDisplaysChanged` notification  
**Params:** `{ id: string }`: the panel's content object  
**Result:** `GetTermPopupDataResponse`

```typescript
interface GetTermPopupDataResponse {
  cases:      string[];                              // the case keys the object's locale declares in labels.json; [] when the registry couldn't be read
  references: Record<string, TermReferenceCount>;    // by term id, for each term the object defines as loaded or last saved
}

interface TermReferenceCount {
  total:      number;                   // items in the loaded `references` lists that target the term
  otherFiles: number;                   // those in files other than the term's own
  variants:   Record<string, number>;   // by variant key; an item without `variant` counts for the default
  fromOtherFiles: { file: string; references: number }[];   // the other files, by path under the content root, in load order
}
```

The host counts the files' `references` lists as they were loaded or last saved (`src/content/termReferences.ts`), each item once per term it targets. A save of any file updates what its list was last saved as, so the counts follow every save, and a reload counts afresh. The popup offers the case keys for a variant's cases, blocks removing a variant that references use and deleting a term that another file references, and shows the counts and the other files that hold them.

**Deleting a term other files reference.** The panel keeps the last counts it was sent, and each text field refuses, whole, any change by the author that would leave no token of such a term (`media/src/editor/termDeletionGuard.ts`): Backspace or Delete next to the token, deleting or typing over a selection that holds it, cut, and undo or redo, which skip CodeMirror's transaction filters and are checked in their commands. A term only its own file references, or none does, deletes as before, and so does a term inserted since the last save, which nothing references yet. A refused change leaves the text as it was, the token flashes, and an error tooltip at the token says how often the term is referenced from how many other files, with a Show references button that opens the term popup on the token; the next key or click closes it. Deleting a block that holds such a term (`BlockView.tsx`) is refused the same way, with the message at the block naming each term. The save backs this up: see `saveContentObject`.

The popup (`media/src/editor/TermPopup.tsx`) opens with a second `[` typed while the reference popup is open with an empty search box, in a text field of a definition, theorem, proof or remark; elsewhere the second `[` does nothing, and inside `$...$` no bracket opens a popup. It also opens on a click on a term token, with F2 on the token next to the caret, with Enter on a selected token, and when the sidebar selects the term. It inserts nothing until the author confirms, and Escape changes nothing. It holds the term's key, display and slug, the display following the default variant's word in brackets and the slug following the slug that word makes, each while it is empty or still the one the word gives, and its variants, one line each with the word, the key made from it, a "listed in the glossary" switch, the default marker, the number of cases and the number of references that name it. Opening a variant shows its cases, each a case key, a base and a suffix. It is placed like the reference popup (`hooks/useReferencePopupPlacement.ts`).

---

### `requestTermForm`

**Direction:** editor panel → extension host  
**Caller:** `TermFormProvider.tsx`, for the reference popup's "Add this form" on a term another entity defines  
**Params:** `RequestTermFormRequest`: an `AddTermFormRequest` and `openedFrom`, the asking panel  
**Result:** `{}`

```typescript
interface AddTermFormRequest {
  termId:   string;   // the term's model id, which its token holds
  termPath: string;
  ownerId:  string;   // the file-backed entity that defines the term
  variant:  string;   // the variant key
  caseKey:  string;   // the case to add
}
```

Webviews can't reach each other, so the host carries the request. It opens or reveals the owner's panel as `selectContentObject` does, promoting `openedFrom` out of preview so it stays open beside it, and selects the owner. Then it hands the request to `TermFormRequests` (`src/views/termFormRequests.ts`): a panel that has said it is ready (`panelReady`) gets it at once in a `termFormRequested` notification; for any other the host holds it, the latest one per panel, until that panel says it is ready, and drops it when the panel closes first. A request is delivered once.

---

### `panelReady`

**Direction:** editor panel → extension host  
**Caller:** `TermFormProvider.tsx`, once, when the panel has loaded its content object and its text fields are on the page  
**Params:** `{ id: string }`: the panel's content object  
**Result:** `{ termForm: AddTermFormRequest | null }`: the request the host held for the panel, which the panel opens its term popup for, or null

Until a panel sends it, `requestTermForm` holds the panel's requests; from then on it delivers them at once. The host forgets that a panel is ready when it closes.

---

### `openExternalUrl`

**Direction:** editor panel → extension host  
**Caller:** `useTargetSelection.ts` (`handleOpenTarget`), for a target of type `external`  
**Params:** `{ url: string }`  
**Result:** `{}`

The host opens the URL with `vscode.env.openExternal`.

---

### `beginSelectTarget`

**Direction:** editor panel → extension host  
**Caller:** `useTargetSelection.ts` (`handleBeginSelectTarget`), when an embed block's target selector, or the reference popup's "Pick in sidebar", starts a pick in the sidebar  
**Params:** `{ selectorId: string; allowedTypes: string[] }`: who started the pick, and the tree node types that can be picked  
**Result:** `{}`

The host remembers the pick and broadcasts `targetSelectionStarted` with the same params. While a pick is pending, another `beginSelectTarget` is ignored.

---

### `endSelectTarget`

**Direction:** sidebar or editor panel → extension host  
**Caller:** `App.tsx` (sidebar), with the node's id when its Select button is clicked and with `null` from "Cancel select target"; `useTargetSelection.ts` (`handleEndSelectTarget`), with `null` from an embed block's Cancel and from the reference popup's Cancel, Escape or closing  
**Params:** `{ targetId: string | null }`  
**Result:** `{}`

Without a pending pick it does nothing. Otherwise the host ends the pick and broadcasts `targetSelectionEnded` with the pending `selectorId` and a `result`: `null` for a cancel or for an id it can't type, else a `ContentTargetObject`:

```typescript
interface ContentTargetObject {
  id:    string;
  type:  string;   // 'chapter' | 'section' | a StandaloneKind | 'definition' | 'theorem' | 'proof' | 'remark' | 'claim' | 'term'
  label: string;   // the object's title, else its name
  path?: string;   // the target's path, the same one getReferenceChoices gives for this id; absent for what it doesn't offer
}
```

---

### `getSelfReferenceDisplaySuggestions`

**Direction:** editor panel → extension host  
**Caller:** `FigureBlock.tsx`, for the suggestions of the figure's self-reference display field (`SuggestionInput`)  
**Params:** `{}`  
**Result:** `{ suggestions: string[] }`: every distinct `self-reference.display` of the loaded figures, the most used first

---

## Notifications

Notifications flow from the extension host to all registered webviews, except `termFormRequested`, which goes to one panel. The client subscribes with `client.onNotification(method, handler)`.

---

### `contentObjectSelected`

**Direction:** extension host → all webviews (broadcast via `MessageServer.notify()`)  
**Triggers:**
- `selectContentObject` handler, when the selected ID changes
- `PanelManager` panel-activated callback (`onDidChangeViewState`), when the user focuses an editor tab directly  
**Params:** `{ id: string }` — the newly selected object ID  
**Subscribers:**
- `App.tsx` (sidebar) — sets `selectedId` and expands ancestors to highlight the node, with no follow-up request
- `NodeView.tsx` (editor panels) — sets `selectedId` directly, with no follow-up request

---

### `targetSelectionStarted`

**Direction:** extension host → all webviews (broadcast via `MessageServer.notify()`)  
**Trigger:** `beginSelectTarget`  
**Params:** `{ selectorId: string; allowedTypes: string[] }`  
**Subscribers:**
- `App.tsx` (sidebar), which shows a Select button on each node whose type is in `allowedTypes` and replaces the reload buttons with "Cancel select target"
- `useTargetSelection.ts` (editor panels), which records `selectorId` as the selector that is picking

---

### `targetSelectionEnded`

**Direction:** extension host → all webviews (broadcast via `MessageServer.notify()`)  
**Trigger:** `endSelectTarget`, while a pick is pending  
**Params:** `{ selectorId: string; result: ContentTargetObject | null }`  
**Subscribers:**
- `App.tsx` (sidebar), which leaves the selection mode
- `useTargetSelection.ts` (editor panels), which clears the picking selector. Only the panel that sent `beginSelectTarget` acts on `result`. For the reference popup's `selectorId`, `reference-popup`, it hands `result`, `null` included, to the popup, which goes on with the picked target's `path`. For any other, it sets the embed block whose id is `selectorId` to the picked target and marks the panel dirty.

---

### `contentObjectUpdated`

**Direction:** extension host → all webviews (broadcast via `MessageServer.notify()`)  
**Trigger:** `saveContentObject`, after the save  
**Params:** `{ id: string }`: the saved object  
**Subscribers:**
- `App.tsx` (sidebar), which asks for the tree again with `getContentTree`
- `TermPopupProvider.tsx` (editor panels), which asks for its terms' reference counts again with `getTermPopupData`

---

### `termFormRequested`

**Direction:** extension host → one editor panel (`PanelManager.notifyPanel()`, not a broadcast)  
**Trigger:** `requestTermForm`, when the owner's panel has already sent `panelReady`  
**Params:** `AddTermFormRequest`  
**Subscriber:** `TermFormProvider.tsx`, which opens the panel's term popup on the term's token at the variant, with a new row for the case

---

### `referenceDisplaysChanged`

**Direction:** extension host → all webviews (broadcast via `MessageServer.notify()`)  
**Triggers:** `src/extension.ts`, whenever what a reference renders as may have changed:
- the display template collection is read again, including when its file changes on disk
- the rulesets are read again, including when a file in `content/rulesets` changes on disk
- a save changes the in-memory model, which can renumber the content
- the content cache is reset, as `reloadModel` does

**Params:** `{}`  
**Subscribers:** `NodeView.tsx` (editor panels), which asks for every display its panel holds again with `resolveReferenceTokens`. A token keeps its old display until the new one arrives. `TermPopupProvider.tsx` asks for its terms' reference counts again with `getTermPopupData`.

---

## Sequence diagrams

### Sidebar startup

```
Sidebar                Extension host
  |                         |
  |--- getContentTree ------>|
  |<-- ContentTreeData ------|
  |                         |
```

### Selecting an object

```
Sidebar                Extension host          All webviews (incl. new panel)
  |                         |                       |
  |-- selectContentObject(id)->|                      |
  |                         | open/reveal panel      |
  |                         | selectedId = id        |
  |                         |--- contentObjectSelected({id})->| (broadcast)
  |<-- {} ------------------|                       |
  |                         |   (sidebar + panels update selectedId directly)
  |                         |                       |
  |                         |<-- getContentObject(id)| (new panel on mount only)
  |                         |--- { contentObject, targetObjects }->|
```

### Saving

```
Editor panel           Extension host
  |                         |
  | (first edit)            |
  |--- setContentObjectDirty->|
  |<-- {} ------------------|
  |                         |
  | (Ctrl+S pressed)        |
  |--- saveContentObject(params)->|
  |                         | reads YAML, merges, writes YAML
  |                         | updates in-memory cache in-place
  |                         | clears dirty flag (tab title)
  |<-- {} ------------------|
```

### Save recursively (no dirty panels)

```
Sidebar                Extension host
  |                         |
  | (context menu)          |
  | collectFileBacked(node) |
  |-- saveRecursively({ids})->|
  |                         | check dirty panels → none
  |                         | saveFromModel(id) × N (writes YAML for each)
  |<-- {} ------------------|
```

### Save recursively (dirty panels present)

```
Sidebar                Extension host
  |                         |
  |-- saveRecursively({ids})->|
  |                         | check dirty panels → found
  |                         | showErrorMessage(labels)
  |<-- {} ------------------|
  |  (no files written)     |
```

### Open YAML file

```
Editor panel           Extension host           VS Code
  |                         |                      |
  | (click "Open YAML file")|                      |
  |-- openContentObjectFile(id)->|                 |
  |                         | PanelManager.promote(id)
  |                         |-- vscode.open(filePath)->|
  |                         |                      | opens YAML in text editor
  |<-- {} ------------------|                      |
```

### Reload model (no dirty panels)

```
Sidebar                Extension host
  |                         |
  | (click Reload)          |
  |--- reloadModel -------->|
  |                         | check dirty panels → none
  |                         | PanelManager.closeAll() → [openIds + filePaths]
  |                         | resetContentCache()
  |                         | reopen panels by file path in new model
  |                         | restore selectedId (by file path, or last reopened)
  |                         | PanelManager.focusWhenReady(selectedId)
  |<-- { books, kb, standalones, selectedId }--|
  | applyTreeData(data)     |
```

### Active panel changes (tab focus)

```
VS Code              Extension host          Sidebar         Editor panels
  |                       |                    |                   |
  | (user clicks tab)     |                    |                   |
  | onDidChangeViewState  |                    |                   |
  |---------------------->|                    |                   |
  |                       | selectedId = nodeId|                   |
  |                       |--- contentObjectSelected({id}) --------------->| (broadcast)
  |                       |    (sidebar + panels update selectedId directly)
```

### Add this form on a term of another file

```
Asking panel           Extension host                 Owner's panel
  |                         |                              |
  |-- requestTermForm(req)->|                              |
  |                         | open owner's panel           |
  |                         | owner not ready: hold req    |
  |<-- {} ------------------|                              |
  |                         |<-- getContentObject ---------| (on mount)
  |                         |<-- panelReady({id}) ---------| (fields on the page)
  |                         |--- { termForm: req } ------->| term popup opens at the variant and case
  |                         |                              |
  | (owner already ready)   |                              |
  |-- requestTermForm(req)->|--- termFormRequested(req) -->| (that panel only)
```

### Reload model (dirty panels present)

```
Sidebar                Extension host
  |                         |
  |--- reloadModel -------->|
  |                         | check dirty panels → found
  |                         | showErrorMessage(labels)
  |<-- { books, kb, standalones, selectedId (unchanged) }--|
  | (tree unchanged)        |
```
