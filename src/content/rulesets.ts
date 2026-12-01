import * as fs from 'fs';
import * as path from 'path';
import yaml from 'js-yaml';
import {
  checkCollectionRulesets, readRuleset, rulesetFileName,
  type DisplayTemplateCollection, type LocaleRulesets, type Ruleset,
} from '@youproof.org/display-templates';

export const RULESETS_DIR = 'rulesets';

export function rulesetsDir(contentRoot: string): string {
  return path.join(contentRoot, RULESETS_DIR);
}

export function rulesetFile(contentRoot: string, name: string, locale: string): string {
  return path.join(rulesetsDir(contentRoot), `${name}.${locale}.yaml`);
}

export interface Rulesets {
  locale: string;
  dir: string;
  /** The locale's rulesets that read without a problem, by name. */
  rulesets: LocaleRulesets;
  /** Every problem found, each naming its file. Empty when every file is valid. */
  errors: string[];
}

function fileProblems(file: string, locales: readonly string[]): string[] {
  const named = rulesetFileName(path.basename(file));
  if (!named || !fs.statSync(file).isFile()) {
    return [`${file}: a ruleset file is named {ruleset-name}.{locale}.yaml, with a kebab-case ruleset name`];
  }
  if (!locales.includes(named.locale)) {
    return [`${file}: '${named.locale}' is not a configured locale. Configured: ${locales.join(', ')}`];
  }
  return [];
}

/**
 * One locale's rulesets, read from `content/rulesets/{ruleset-name}.{locale}.yaml`
 * by the rules the site build reads them with. A missing folder holds none. A file
 * of another configured locale is not read, but a file the site would refuse by
 * its name alone is reported whatever its locale.
 */
export function readRulesets(contentRoot: string, locale: string, locales: readonly string[]): Rulesets {
  const dir = rulesetsDir(contentRoot);
  const rulesets: Record<string, Ruleset> = {};
  const errors: string[] = [];
  const result = (): Rulesets => ({ locale, dir, rulesets, errors });
  if (!fs.existsSync(dir)) return result();
  const names = fs.readdirSync(dir).filter((name) => !name.startsWith('.')).sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const file = path.join(dir, name);
    const problems = fileProblems(file, locales);
    if (problems.length > 0) {
      errors.push(...problems);
      continue;
    }
    const named = rulesetFileName(name)!;
    if (named.locale !== locale) continue;
    let raw: unknown;
    try {
      raw = yaml.load(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      errors.push(`${file}: ${(err as Error).message}`);
      continue;
    }
    const read = readRuleset(raw, named.name, locale);
    if (read.ruleset) rulesets[named.name] = read.ruleset;
    else errors.push(...read.errors.map((error) => `${file}: ${error}`));
  }
  return result();
}

/** The templates of the collection that apply a ruleset its locale doesn't have, as the site build rejects them. */
export function missingRulesets(collection: DisplayTemplateCollection, rulesets: Rulesets): string[] {
  return checkCollectionRulesets(collection, rulesets.locale, rulesets.rulesets);
}

const SHOWN_ERRORS = 5;

export function describeRulesetErrors({ errors }: Rulesets, missing: readonly string[]): string | undefined {
  const problems = [...errors, ...missing];
  if (problems.length === 0) return undefined;
  const shown = problems.slice(0, SHOWN_ERRORS).join('; ');
  const more = problems.length > SHOWN_ERRORS ? ` (and ${problems.length - SHOWN_ERRORS} more)` : '';
  return `The rulesets have ${problems.length === 1 ? 'a problem' : `${problems.length} problems`}: ${shown}${more}. ` +
    `Until it is fixed, the editor leaves out a ruleset with a problem, and a reference whose template applies a missing ruleset shows an error.`;
}
