import type { EntityTypeLabels } from '../shared/types';
import { LabelSelect } from './EntityLabelPicker';
import { claimLabelChoice } from './labelPickerState';

export interface ClaimLabelProps {
  locale:              string;
  type:                'definition' | 'theorem' | 'remark';
  claimLabel:          string | undefined;
  claimLabelVariants?: EntityTypeLabels;
  labelRegistryError?: string;
  hasClaims:           boolean;
}

const claimState = ({ claimLabel, claimLabelVariants, labelRegistryError, hasClaims }: ClaimLabelProps) =>
  claimLabelChoice(claimLabel, claimLabelVariants, labelRegistryError, hasClaims);

interface PickerProps extends ClaimLabelProps {
  onChange: (claimLabel: string | undefined) => void;
}

export default function ClaimLabelPicker(props: PickerProps) {
  const choice = claimState(props);
  if (!choice.showPicker) return null;

  return (
    <LabelSelect
      className="entity-label-picker claim-label-picker" value={props.claimLabel} choice={choice}
      invalid={choice.isUnknown} onChange={props.onChange}
    />
  );
}

export function ClaimLabelHints(props: ClaimLabelProps) {
  const { locale, type, claimLabel, hasClaims } = props;
  const { isUnknown } = claimState(props);

  return (
    <>
      {isUnknown && (
        <div className="field-hint">
          <code>{claimLabel}</code> is not a claim label in <code>{locale}</code>. The site build rejects it.
        </div>
      )}
      {!isUnknown && claimLabel !== undefined && !hasClaims && (
        <div className="field-hint">
          This {type} has no claim blocks, so its <code>claim-label</code> names no claim yet.
        </div>
      )}
    </>
  );
}
