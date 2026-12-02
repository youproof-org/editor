import * as path from 'path';
import * as vscode from 'vscode';
import { MessageServer } from './protocol/messageServer';
import { SidebarProvider } from './views/sidebarProvider';
import { PanelManager } from './views/panelManager';
import { TermFormRequests } from './views/termFormRequests';
import { loadContent } from './content/loader';
import { labelCases } from '@youproof.org/content-model';
import { setLocales } from './content/locales';
import { readServicesData, ServicesDataError, type ServicesData } from './content/servicesData';
import {
  describeDisplayTemplateErrors, DISPLAY_TEMPLATES_DIR, displayTemplatesFile, readDisplayTemplates, type DisplayTemplates,
} from './content/displayTemplates';
import { describeRulesetErrors, missingRulesets, readRulesets, rulesetsDir, type Rulesets } from './content/rulesets';
import { describeNumberingProblems, numberContent, type ContentNumbering, type ReferenceResolution } from './content/numbering';
import { describeLoadedReferenceProblems } from './content/references';
import type { LoadedContent } from './content/model';
import { registerHandlers, resolveContentRoot, resolveServicesRootSetting } from './handlers';

// ─── Activation ───────────────────────────────────────────────────────────────

export function activate(context: vscode.ExtensionContext): void {
  const server = new MessageServer();
  let contentCache: LoadedContent | null = null;
  let services: ServicesData | null = null;
  let selectedId: string | null = null;
  // The editor loads exactly one locale at a time; youproof.defaultLocale (else the
  // first configured locale) on startup, switched by the per-locale reload buttons (see the reloadModel handler).
  let activeLocale: string | null = null;
  let displayTemplates: DisplayTemplates | null = null;
  let rulesets: Rulesets | null = null;
  let reportedNumberingProblems: string | undefined;
  let numbering: ContentNumbering | null = null;

  function referenceDisplaysChanged(): void {
    server.notify('referenceDisplaysChanged', {});
  }

  function reloadServices(): ServicesData {
    services = null;
    setLocales([]);
    const loaded = readServicesData(
      resolveServicesRootSetting(context, resolveContentRoot(context)),
      vscode.workspace.getConfiguration('youproof').get<string>('defaultLocale'),
    );
    setLocales(loaded.localeConfig.locales);
    if (loaded.labelRegistryError) {
      vscode.window.showErrorMessage(`${loaded.labelRegistryError} The entity label picker is unavailable until it is fixed.`);
    }
    if (!activeLocale || !loaded.localeConfig.locales.includes(activeLocale)) {
      activeLocale = loaded.localeConfig.defaultLocale;
    }
    services = loaded;
    return loaded;
  }

  function getServices(): ServicesData {
    return services ?? reloadServices();
  }

  function reloadDisplayTemplates(): DisplayTemplates {
    const { localeConfig, labelRegistry } = getServices();
    const loaded = readDisplayTemplates(
      resolveContentRoot(context), activeLocale ?? localeConfig.defaultLocale, labelRegistry, localeConfig.locales,
    );
    const problem = describeDisplayTemplateErrors(loaded);
    if (problem) vscode.window.showErrorMessage(problem);
    displayTemplates = loaded;
    if (rulesets?.locale === loaded.locale) reportMissingRulesets(loaded, rulesets);
    referenceDisplaysChanged();
    return loaded;
  }

  function getDisplayTemplates(): DisplayTemplates {
    const locale = activeLocale ?? getServices().localeConfig.defaultLocale;
    return displayTemplates?.locale === locale ? displayTemplates : reloadDisplayTemplates();
  }

  function reportMissingRulesets(templates: DisplayTemplates, loaded: Rulesets): void {
    const problem = describeRulesetErrors({ ...loaded, errors: [] }, missingRulesets(templates.collection, loaded));
    if (problem) vscode.window.showErrorMessage(problem);
  }

  function reloadRulesets(): Rulesets {
    const { localeConfig } = getServices();
    const loaded = readRulesets(resolveContentRoot(context), activeLocale ?? localeConfig.defaultLocale, localeConfig.locales);
    const missing = displayTemplates?.locale === loaded.locale ? missingRulesets(displayTemplates.collection, loaded) : [];
    const problem = describeRulesetErrors(loaded, missing);
    if (problem) vscode.window.showErrorMessage(problem);
    rulesets = loaded;
    referenceDisplaysChanged();
    return loaded;
  }

  function getRulesets(): Rulesets {
    const locale = activeLocale ?? getServices().localeConfig.defaultLocale;
    return rulesets?.locale === locale ? rulesets : reloadRulesets();
  }

  function getContent(): LoadedContent {
    if (!contentCache) {
      const { localeConfig, labelRegistry } = getServices();
      const locale = activeLocale ?? localeConfig.defaultLocale;
      contentCache = loadContent(
        resolveContentRoot(context), locale, localeConfig.locales[0], getDisplayTemplates().collection,
        labelRegistry ? labelCases(labelRegistry, locale) : undefined,
      );
      reportNumberingProblems(contentCache);
      reportReferenceProblems(contentCache);
    }
    return contentCache;
  }

  function getNumbering(): ContentNumbering {
    const content = getContent();
    numbering ??= numberContent(content);
    return numbering;
  }

  function getReferenceResolution(): ReferenceResolution | string {
    const { labelRegistry } = getServices();
    if (!labelRegistry) return 'The label registry could not be read, so references can\'t be rendered until it is fixed.';
    return {
      numbering: getNumbering(),
      templates: getDisplayTemplates().collection,
      rulesets: getRulesets().rulesets,
      registry: labelRegistry,
    };
  }

  // Shown when the problems change, so a save that leaves them as they were
  // doesn't show them again; a reload always does.
  function reportNumberingProblems(content: LoadedContent): void {
    numbering = numberContent(content);
    const problem = describeNumberingProblems(numbering.problems);
    if (problem && problem !== reportedNumberingProblems) vscode.window.showErrorMessage(problem);
    reportedNumberingProblems = problem;
  }

  function reportReferenceProblems(content: LoadedContent): void {
    const files = [...content.idToObject.values()].flatMap((obj) => {
      const { filePath, references } = obj as { filePath?: string; references?: { problems?: string[] } };
      return filePath && references?.problems?.length
        ? [{ filePath: path.relative(resolveContentRoot(context), filePath), problems: references.problems }] : [];
    });
    const problem = describeLoadedReferenceProblems(files);
    if (problem) vscode.window.showErrorMessage(problem);
  }

  const contentRootSet = !!vscode.workspace.getConfiguration('youproof').get<string>('contentRoot')?.trim();
  if (contentRootSet) {
    try {
      reloadServices();
      reloadDisplayTemplates();
      reloadRulesets();
    } catch (err) {
      if (err instanceof ServicesDataError) vscode.window.showErrorMessage(err.message);
      else throw err;
    }
    watchDisplayTemplates();
    watchRulesets();
  }

  function watchDisplayTemplates(): void {
    const dir = vscode.Uri.file(path.join(resolveContentRoot(context), DISPLAY_TEMPLATES_DIR));
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(dir, 'display-templates.*.yaml'));
    const onChange = (uri: vscode.Uri): void => {
      if (!services) return;
      const locale = activeLocale ?? services.localeConfig.defaultLocale;
      if (uri.fsPath === displayTemplatesFile(resolveContentRoot(context), locale)) reloadDisplayTemplates();
    };
    watcher.onDidChange(onChange);
    watcher.onDidCreate(onChange);
    watcher.onDidDelete(onChange);
    context.subscriptions.push(watcher);
  }

  // Any file in the folder, since one the site would refuse by its name is reported too.
  function watchRulesets(): void {
    const dir = vscode.Uri.file(rulesetsDir(resolveContentRoot(context)));
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(dir, '*'));
    const onChange = (): void => {
      if (services) reloadRulesets();
    };
    watcher.onDidChange(onChange);
    watcher.onDidCreate(onChange);
    watcher.onDidDelete(onChange);
    context.subscriptions.push(watcher);
  }

  const panelManager = new PanelManager(context, server, (nodeId) => {
    if (nodeId !== selectedId) {
      selectedId = nodeId;
      server.notify('contentObjectSelected', { id: nodeId });
    }
  }, (id) => getContent().idToObject.has(id));
  const termForms = new TermFormRequests((ownerId, request) => panelManager.notifyPanel(ownerId, 'termFormRequested', request));
  panelManager.onPanelClosed((nodeId) => termForms.panelClosed(nodeId));

  registerHandlers({
    server,
    panelManager,
    context,
    getContent,
    getServices,
    reloadServices:    () => {
      displayTemplates = null;
      rulesets = null;
      return reloadServices();
    },
    getSelectedId:     () => selectedId,
    setSelectedId:     (id) => { selectedId = id; },
    resetContentCache: () => {
      contentCache = null;
      numbering = null;
      reportedNumberingProblems = undefined;
      referenceDisplaysChanged();
    },
    contentChanged:    () => {
      numbering = null;
      if (contentCache) reportNumberingProblems(contentCache);
      referenceDisplaysChanged();
    },
    getActiveLocale:   () => activeLocale ?? getServices().localeConfig.defaultLocale,
    setActiveLocale:   (l) => {
      activeLocale = l;
      getDisplayTemplates();
      getRulesets();
    },
    getDisplayTemplates: () => getDisplayTemplates().collection,
    getRulesets: () => getRulesets().rulesets,
    getReferenceResolution,
    termForms,
  });

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SidebarProvider.viewId, new SidebarProvider(context, server)),
  );
}

export function deactivate(): void {}
