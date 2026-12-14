'use client';

import classes from './Seg.module.css';

/**
 * A group of buttons where one is pressed: a filter, or a choice of two or three. Each is a real
 * button with `aria-pressed`, so it works from the keyboard and reads right to a screen reader.
 */
export function Seg<T extends string>({
  label,
  labelledBy,
  value,
  options,
  onChange,
  disabled,
}: {
  /** The group's accessible name, when there is no visible label to point at. */
  label?: string;
  labelledBy?: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className={classes.seg} role="group" aria-label={label} aria-labelledby={labelledBy}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={classes.option}
          aria-pressed={value === o.value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
