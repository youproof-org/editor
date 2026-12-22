# editor
VS Code extension for editing YAML content files for youproof.org

## Settings

- `youproof.contentRoot`: the content repo's `content/` directory. Absolute, or relative to the workspace root. The editor reads the loaded locale's display templates from `display-templates/` and its rulesets, such as the `definite-articles` that `the()` applies, from `rulesets/` under it, and reads them again when a file there changes. A file with a problem is shown in an error pop-up.
- `youproof.servicesRoot`: a services checkout. The editor reads its locales from `apps/website/lib/i18n/locales.json` and the label variants and case keys from `apps/website/lib/i18n/labels.json`, which the terms' cases are checked against and the term popup offers, at startup and on every content reload. Absolute, or relative to the workspace root. When unset, it is `<contentRoot>/../../services`, a `services` folder beside the content repo.
- `youproof.defaultLocale`: the locale loaded on startup. It must be one of the locales in `locales.json`; any other value is an error and no content loads. When unset, the first locale in `locales.json` is used.

## Standalone items

The Content Explorer lists the articles, newsletters, pages and landings after the knowledge base, a group for each kind with items in the loaded locale, each item with its sections. A panel edits an item's abstract, prologue and epilogue, and a section's body, as for a chapter; the item's metadata, such as `excerpt`, `meta`, `thumbnail` and `published-at`, is kept as the file has it. The reference popup offers the items, which take a `text` reference, and their sections, numbered within their item; a page's panel offers only pages, which is all the site lets a page reference. The site numbers neither embeds nor figures on a standalone page, so a standalone panel has no Embed block, no figure self-reference and no `[*]`, and the save refuses a file that holds one. See `docs/extension-messaging.md` (`getContentTree`, `saveContentObject`, `getReferenceChoices`).

## Terms other files reference

A term that references in other files name can't be deleted from the text: Backspace, Delete, typing over or cutting a selection that holds it, undo, and deleting a block that holds it are refused, with an error at the term or the block naming how often it is referenced from how many other files, and the save refuses a file that leaves such a term out. The counts are those of the files as loaded or last saved. The reference popup's "Add this form" on a term of another file opens that file's panel and its term popup there, and that panel's save writes the new form. See `docs/extension-messaging.md` (`getTermPopupData`, `requestTermForm`).

## Building

The extension bundles two packages from a services checkout, `@youproof.org/content-model` and `@youproof.org/display-templates` (`packages/*/src` there), so building needs one. The build looks in `SERVICES_DIR` when it is set, and otherwise in a `services` folder beside this repo, and stops with an error naming the path when the packages aren't there. This is separate from `youproof.servicesRoot`, which is where the installed extension reads its data at runtime.

- `npm run typecheck`: `tsc` over `src/` and the two packages.
- `npm run build`: type-checks, then bundles `out/extension.js`, `media/panel.js` and `media/editor.js` with esbuild.
- `npm test`: type-checks, bundles, and runs `test/*.test.mjs` against `out/test/host.js`. `test/real-content.test.mjs` also loads, saves and rewraps every file of the real content, read from `YOUPROOF_CONTENT_DIR` or from a content checkout beside this repo, and is skipped when there is neither.
- `npm run test:ui`: bundles, and runs `test/ui/*.ui.test.mjs`, which drive the real `media/editor.js` and `media/panel.js` in headless Chromium against the real extension (`out/extension.js`), with `test/ui/vscodeFake.mjs` standing in for VS Code and its editor tabs, on a copy of the small content tree in `test/ui/fixture/content`. It needs Playwright's Chromium (`npx playwright install chromium`) and takes about half a minute. With `YOUPROOF_CONTENT_DIR` set to a content checkout it also saves every real file unedited through the webview, which takes about six minutes.
- `npm run release`: also requires the services checkout to be clean, and names its commit in the release notes.

A new template, ruleset or label variant reaches the editor through the content and services data it reads at runtime. A change to the packages themselves, such as a new builtin, reaches it only in a new editor build.

## CI

`.github/workflows/ci.yml` runs `npm ci`, `npm test` and `npm run test:ui` on Node 24.18.0 for pull requests into `development` and for pushes to `development` and `stable/released`. It checks out services beside the editor, at the services branch with the same name as the editor branch when there is one and at `development` otherwise, and logs the services commit it used as a notice on the run. Services needs no install for this, since the build reads only the two packages' sources. The real-content tests are skipped in CI, because the content repo is private.
