// $...$ inline math — same token as the formula group of SYNTAX_RE in CodeMirrorField.tsx.
// Replace each formula with an equal-length run of blanks so bracket scans never
// match inside math, while preserving character offsets (the loader's term order
// and termDraft.ts rely on the match .index).
const FORMULA_RE = /\$[^$\n]+\$/g;

export function maskFormulas(text: string): string {
  return text.replace(FORMULA_RE, m => ' '.repeat(m.length));
}
