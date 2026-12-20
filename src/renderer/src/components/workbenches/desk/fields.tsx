import { useState, type ReactNode, type ButtonHTMLAttributes } from 'react';
import type { Vec3 } from '@shared/staging';
import { round } from '@shared/stage-tools';
export function IconTap({
  title,
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return (
    <button type="button" className={'desk-icon ' + className} title={title} aria-label={title} {...props}>
      {children}
    </button>
  );
}
export function Group({ label, extra, children }: { label: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="desk-group">
      <div className="desk-caption">
        <span>{label}</span>
        {extra}
      </div>
      {children}
    </section>
  );
}
export function Name({
  label,
  value,
  onSave,
}: {
  label: string;
  value: string;
  onSave: (v: string) => void;
}) {
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <label className="desk-field">
      <span>{label}</span>
      <input
        aria-label={label}
        value={edit ?? value}
        maxLength={120}
        onChange={(e) => setEdit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={() => {
          if (edit?.trim() && edit.trim() !== value) onSave(edit.trim());
          setEdit(null);
        }}
      />
    </label>
  );
}
export function Range({
  name,
  value,
  low,
  high,
  step = 1,
  unit = '°',
  onSet,
}: {
  name: string;
  value: number;
  low: number;
  high: number;
  step?: number;
  unit?: string;
  onSet: (v: number) => void;
}) {
  return (
    <label className="desk-slider">
      <span>
        <span>{name}</span>
        <output>
          {step < 1 ? value.toFixed(2) : Math.round(value)}
          {unit}
        </output>
      </span>
      <input
        style={
          {
            '--percent': Math.max(0, Math.min(100, ((value - low) * 100) / (high - low))) + '%',
          } as React.CSSProperties
        }
        type="range"
        aria-label={name}
        min={low}
        max={high}
        step={step}
        value={value}
        onChange={(e) => onSet(e.target.valueAsNumber)}
      />
    </label>
  );
}
function AxisValue({
  axis,
  label,
  n,
  step,
  onSet,
}: {
  axis: string;
  label: string;
  n: number;
  step: number;
  onSet: (n: number) => void;
}) {
  const [text, write] = useState<string | null>(null);
  return (
    <label>
      <span>{axis}</span>
      <input
        type="number"
        aria-label={label + ' ' + axis}
        step={step}
        value={text ?? round(n, 3)}
        onChange={(e) => {
          write(e.target.value);
          if (Number.isFinite(e.target.valueAsNumber)) onSet(e.target.valueAsNumber);
        }}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => write(null)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
    </label>
  );
}
export function Triple({
  value,
  label,
  step = 0.1,
  onSet,
}: {
  value: Vec3;
  label: string;
  step?: number;
  onSet: (v: Vec3) => void;
}) {
  return (
    <Group label={label}>
      <div className="desk-xyz">
        {['X', 'Y', 'Z'].map((axis, i) => (
          <AxisValue
            axis={axis}
            key={axis}
            label={label}
            n={value[i]}
            step={step}
            onSet={(n) => {
              const changed: Vec3 = [...value];
              changed[i] = n;
              onSet(changed);
            }}
          />
        ))}
      </div>
    </Group>
  );
}
export function Palette({
  label,
  value,
  colors,
  onSet,
}: {
  label: string;
  value: string;
  colors: string[];
  onSet: (v: string) => void;
}) {
  return (
    <Group label={label}>
      <div className="desk-swatches">
        {colors.map((color) => (
          <button
            key={color}
            aria-pressed={color.toLowerCase() === value.toLowerCase()}
            title={'颜色 ' + color}
            onClick={() => onSet(color)}
          >
            <span style={{ backgroundColor: color }} />
          </button>
        ))}
        <input aria-label="自定义颜色" type="color" value={value} onChange={(e) => onSet(e.target.value)} />
      </div>
    </Group>
  );
}
