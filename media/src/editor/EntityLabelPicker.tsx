import type { EntityTypeLabels, KbEntityType } from '../shared/types';
import { entityLabelChoice, type LabelChoice } from './labelPickerState';

export interface EntityLabelProps {
  locale:              string;
  type:                KbEntityType;
  label:               string | undefined;
  hasLabelsBlock:      boolean;
  labelVariants?:      EntityTypeLabels;
  labelRegistryError?: string;
}

const labelState = ({ label, labelVariants, labelRegistryError }: EntityLabelProps) =>
  entityLabelChoice(label, labelVariants, labelRegistryError);

interface PickerProps extends EntityLabelProps {
  onChange: (label: string | undefined) => void;
}

interface LabelSelectProps {
  className: string;
  value:     string | undefined;
  choice:    LabelChoice;
  invalid:   boolean;
  onChange:  (value: string | undefined) => void;
}

export function LabelSelect({ className, value, choice, invalid, onChange }: LabelSelectProps) {
  const { variants, defaultKey, isUnknown } = choice;
  return (
    <select
      className={`field-input ${className}${invalid ? ' field-input--invalid' : ''}`}
      value={value ?? defaultKey ?? ''}
      onChange={e => onChange(e.target.value === defaultKey ? undefined : e.target.value)}
    >
      {variants.map(v => (
        <option key={v.key} value={v.key}>
          {v.canonical} ({v.key}){v.key === defaultKey ? ', default' : ''}
        </option>
      ))}
      {isUnknown && <option value={value}>{value} (unknown)</option>}
    </select>
  );
}

export default function EntityLabelPicker(props: PickerProps) {
  const { label, hasLabelsBlock, onChange } = props;
  const choice = labelState(props);
  if (!choice.showPicker) return null;

  return (
    <LabelSelect
      className="entity-label-picker" value={label} choice={choice}
      invalid={choice.isUnknown || hasLabelsBlock} onChange={onChange}
    />
  );
}

export function EntityLabelHints(props: EntityLabelProps) {
  const { locale, type, label, hasLabelsBlock, labelVariants, labelRegistryError } = props;
  const { isUnknown } = labelState(props);

  return (
    <>
      {labelRegistryError && (
        <div className="field-hint">The label registry is unavailable: {labelRegistryError}</div>
      )}
      {!labelRegistryError && !labelVariants && (
        <div className="field-hint">
          The editor has no {type} labels for locale <code>{locale}</code>.
        </div>
      )}
      {isUnknown && (
        <div className="field-hint">
          <code>{label}</code> is not a {type} label in <code>{locale}</code>. The site build rejects it.
        </div>
      )}
      {hasLabelsBlock && (
        <div className="field-hint">
          This file still has a <code>labels</code> block, which the site no longer accepts. Saving is
          refused until it is removed from the YAML file and the content is reloaded.
        </div>
      )}
    </>
  );
}
