import type { ContentBlock, EntityLabelVariant, EntityTypeLabels } from '../shared/types';

export interface LabelChoice {
  variants:   EntityLabelVariant[];
  defaultKey: string | undefined;
  isUnknown:  boolean;
  showPicker: boolean;
}

function choice(value: string | undefined, labelVariants: EntityTypeLabels | undefined, registryError: string | undefined) {
  const variants   = labelVariants?.variants ?? [];
  const defaultKey = labelVariants?.default;
  const isUnknown  = !registryError && value !== undefined && !variants.some(v => v.key === value);
  return { variants, defaultKey, isUnknown };
}

export function entityLabelChoice(
  label: string | undefined, labelVariants: EntityTypeLabels | undefined, registryError: string | undefined,
): LabelChoice {
  const state = choice(label, labelVariants, registryError);
  return { ...state, showPicker: !registryError && (state.variants.length > 1 || state.isUnknown) };
}

/**
 * The claim noun is offered where it names something: on an entity with a claim
 * block, or one whose file already declares a noun, so that it can be removed. An
 * unknown value always shows, so the bad value is visible.
 */
export function claimLabelChoice(
  claimLabel: string | undefined, claimLabelVariants: EntityTypeLabels | undefined, registryError: string | undefined,
  hasClaims: boolean,
): LabelChoice {
  const state = choice(claimLabel, claimLabelVariants, registryError);
  const relevant = hasClaims || claimLabel !== undefined;
  return { ...state, showPicker: !registryError && (state.isUnknown || (relevant && state.variants.length > 1)) };
}

export function hasClaimBlock(blocks: readonly ContentBlock[]): boolean {
  return blocks.some(b =>
    b.blockType === 'claim' || ((b.blockType === 'subsection' || b.blockType === 'details') && hasClaimBlock(b.blocks)));
}
