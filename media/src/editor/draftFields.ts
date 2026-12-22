import { STANDALONE_KINDS, type ContentBlock, type ContentObjectData, type StandaloneKind } from '../shared/types';

/** The fields of a draft that hold blocks, in the order the panel shows them. */
export type BlockField = 'abstract' | 'prerequisiteWarning' | 'prologue' | 'epilogue' | 'body';

export function isStandaloneType(type: string): type is StandaloneKind {
  return (STANDALONE_KINDS as readonly string[]).includes(type);
}

export function blockFieldsOf(draft: ContentObjectData): BlockField[] {
  if (draft.type === 'chapter') return ['abstract', 'prerequisiteWarning', 'prologue', 'epilogue'];
  if (isStandaloneType(draft.type)) return ['abstract', 'prologue', 'epilogue'];
  return ['body'];
}

/** The blocks of `field` in `draft`, which has the field. */
export function blocksOf(draft: ContentObjectData, field: BlockField): ContentBlock[] {
  return (draft as unknown as Record<BlockField, ContentBlock[]>)[field];
}

/** `draft` with each of its block fields replaced by what `update` makes of it. */
export function mapBlockFields(draft: ContentObjectData, update: (blocks: ContentBlock[], field: BlockField) => ContentBlock[]): ContentObjectData {
  const next = { ...draft } as unknown as Record<BlockField, ContentBlock[]>;
  for (const field of blockFieldsOf(draft)) next[field] = update(blocksOf(draft, field), field);
  return next as unknown as ContentObjectData;
}

/**
 * The standalone kind of the panel's file, when it is a standalone item or one of
 * its sections. The site numbers neither embeds nor figures there, so such a panel
 * offers no embed block, no figure self-reference and no `[*]`.
 */
export function standaloneOf(draft: ContentObjectData): StandaloneKind | undefined {
  if (isStandaloneType(draft.type)) return draft.type;
  return draft.type === 'section' ? draft.standalone : undefined;
}
