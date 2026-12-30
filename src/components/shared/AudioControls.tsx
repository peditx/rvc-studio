import React, {useRef, useState} from 'react';
import {AlertCircle, Copy, FolderOpen, Play, RotateCcw, Square, Terminal, X} from 'lucide-react';
import {BridgeDispatchResult} from '../../bridges/rvcBackendBridge';
import {useI18n} from '../../i18n/translations';

interface SectionHeaderProps {
  title: string;
  subtitle: string;
  actions?: React.ReactNode;
}

export function SectionHeader({title, subtitle, actions}: SectionHeaderProps) {
  return (
    <div className="flex flex-col gap-3 pb-5 border-b border-zinc-200 dark:border-[#1E1E24] sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          {title}
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400 max-w-3xl">
          {subtitle}
        </p>
      </div>
      {actions ? <div className="flex items-center gap-2.5 shrink-0">{actions}</div> : null}
    </div>
  );
}

/* ---------- Hardware-Grade Precision Rotary Knob ---------- */

interface StudioRotaryKnobProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  formatValue?: (val: number) => string;
  hint?: string;
  onChange: (value: number) => void;
}

export function StudioRotaryKnob({
  id,
  label,
  value,
  min,
  max,
  step,
  defaultValue,
  formatValue,
  hint,
  onChange,
}: StudioRotaryKnobProps) {
  const {tr} = useI18n();
  const dragRef = useRef<{startY: number; startValue: number} | null>(null);
  const norm = Math.max(0, Math.min(1, (value - min) / (max - min)));

  const startAngle = -135;
  const currentAngle = startAngle + norm * 270;

  const size = 76;
  const cx = size / 2;
  const cy = size / 2;
  const r = 29;

  const polarToCartesian = (deg: number, radius: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return {
      x: cx + radius * Math.cos(rad),
      y: cy + radius * Math.sin(rad),
    };
  };

  const describeArc = (a0: number, a1: number, radius: number) => {
    const p0 = polarToCartesian(a0, radius);
    const p1 = polarToCartesian(a1, radius);
    const largeArc = a1 - a0 > 180 ? 1 : 0;
    return `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
  };

  const snapValue = (raw: number) => {
    const clamped = Math.max(min, Math.min(max, raw));
    const steps = Math.round((clamped - min) / step);
    const precision = step.toString().includes('.') ? step.toString().split('.')[1].length : 0;
    return Number((min + steps * step).toFixed(precision));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = {startY: e.clientY, startValue: value};
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dy = dragRef.current.startY - e.clientY;
    const range = max - min;
    const next = snapValue(dragRef.current.startValue + (dy / 140) * range);
    if (next !== value) onChange(next);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const dir = e.deltaY < 0 ? 1 : -1;
    onChange(snapValue(value + dir * step));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(snapValue(value + step));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(snapValue(value - step));
    }
  };

  const indicatorStart = polarToCartesian(currentAngle, 10);
  const indicatorEnd = polarToCartesian(currentAngle, 21);
  const displayValue = formatValue ? formatValue(value) : String(value);

  return (
    <div className="flex flex-col items-center text-center p-3 rounded-lg border border-zinc-200 dark:border-[#222228] bg-zinc-50/80 dark:bg-[#0B0B0E]">
      <div className="w-full flex items-center justify-between gap-1 mb-1">
        <span className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400 truncate">
          {label}
        </span>
        {value !== defaultValue ? (
          <button
            type="button"
            onClick={() => onChange(defaultValue)}
            title={tr(`Reset to ${defaultValue}`, `بازنشانی به ${defaultValue}`)}
            className="p-0.5 rounded text-zinc-400 hover:text-[#DC4433] transition-colors shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        ) : (
          <span className="w-4" />
        )}
      </div>

      <div
        id={id}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        onDoubleClick={() => onChange(defaultValue)}
        onKeyDown={handleKeyDown}
        title={hint || tr('Drag vertically, scroll, or double-click to reset', 'برای تغییر به بالا/پایین بکشید، اسکرول کنید یا دابل‌کلیک برای بازنشانی')}
        className="relative cursor-ns-resize select-none focus-visible:outline-2 focus-visible:outline-[#DC4433] rounded-full"
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          <path
            d={describeArc(-135, 135, r)}
            fill="none"
            stroke="currentColor"
            strokeWidth={3.5}
            strokeLinecap="round"
            className="text-zinc-200 dark:text-[#232329]"
          />

          {norm > 0.005 && (
            <path
              d={describeArc(-135, currentAngle, r)}
              fill="none"
              stroke="currentColor"
              strokeWidth={3.5}
              strokeLinecap="round"
              className="text-zinc-800 dark:text-zinc-200"
            />
          )}

          <circle
            cx={cx}
            cy={cy}
            r={22}
            className="fill-white dark:fill-[#1A1A1F] stroke-zinc-300 dark:stroke-[#2E2E36]"
            strokeWidth={1.25}
          />

          <circle
            cx={cx}
            cy={cy}
            r={17}
            className="fill-zinc-50 dark:fill-[#111115]"
          />

          <line
            x1={indicatorStart.x}
            y1={indicatorStart.y}
            x2={indicatorEnd.x}
            y2={indicatorEnd.y}
            stroke="#DC4433"
            strokeWidth={2.2}
            strokeLinecap="round"
          />
        </svg>
      </div>

      <div className="mt-1 font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
        {displayValue}
      </div>
      {hint ? (
        <p className="mt-1 text-[10px] leading-snug text-zinc-500 dark:text-zinc-500 line-clamp-2">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/* ---------- Tactile DAW Segmented Selector Matrix ---------- */

interface SegmentedOption {
  value: string;
  label: string;
  sublabel?: string;
}

interface StudioSegmentedControlProps {
  label: string;
  value: string;
  options: SegmentedOption[];
  hint?: string;
  onChange: (value: string) => void;
}

export function StudioSegmentedControl({
  label,
  value,
  options,
  hint,
  onChange,
}: StudioSegmentedControlProps) {
  return (
    <div className="space-y-1.5">
      <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
        {label}
      </span>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-1.5">
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => onChange(opt.value)}
              className={`px-2.5 py-2 rounded-md border text-start transition-colors focus-visible:outline-2 focus-visible:outline-[#DC4433] ${
                active
                  ? 'bg-zinc-900 text-white border-zinc-900 dark:bg-zinc-100 dark:text-zinc-950 dark:border-zinc-100'
                  : 'bg-zinc-50 dark:bg-[#09090B] border-zinc-200 dark:border-[#222228] text-zinc-700 dark:text-zinc-400 hover:border-zinc-300 dark:hover:border-zinc-600'
              }`}
            >
              <div className="font-mono text-xs font-semibold truncate">{opt.label}</div>
              {opt.sublabel ? (
                <div className="text-[10px] opacity-75 truncate">{opt.sublabel}</div>
              ) : null}
            </button>
          );
        })}
      </div>
      {hint ? (
        <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">{hint}</p>
      ) : null}
    </div>
  );
}

/* ---------- Linear Fader Slider ---------- */

interface SliderParameterProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit?: string;
  formatValue?: (val: number) => string;
  hint?: string;
  onChange: (value: number) => void;
}

export function SliderParameter({
  id,
  label,
  value,
  min,
  max,
  step,
  defaultValue,
  unit = '',
  formatValue,
  hint,
  onChange,
}: SliderParameterProps) {
  const {tr} = useI18n();
  const displayValue = formatValue ? formatValue(value) : `${value}${unit ? ` ${unit}` : ''}`;
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          className="text-xs font-medium text-zinc-700 dark:text-zinc-300"
        >
          {label}
        </label>
        <div className="flex items-center gap-2 shrink-0">
          <span dir="ltr" className="font-mono text-xs font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
            {displayValue}
          </span>
          {value !== defaultValue && (
            <button
              type="button"
              onClick={() => onChange(defaultValue)}
              title={tr(`Reset to ${defaultValue}`, `بازنشانی به ${defaultValue}`)}
              className="p-1 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors focus-visible:outline-2 focus-visible:outline-[#DC4433]"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      <input
        id={id}
        dir="ltr"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={{
          background: `linear-gradient(to right, #DC4433 ${pct}%, rgba(161,161,170,0.22) ${pct}%)`,
        }}
        className="studio-slider w-full cursor-pointer"
      />

      {hint ? (
        <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">{hint}</p>
      ) : null}
    </div>
  );
}

interface SelectOption {
  value: string;
  label: string;
}

interface SelectFieldProps {
  id: string;
  label: string;
  value: string;
  options: SelectOption[];
  hint?: string;
  onChange: (value: string) => void;
}

export function SelectField({id, label, value, options, hint, onChange}: SelectFieldProps) {
  return (
    <div className="space-y-1.5">
      <label
        htmlFor={id}
        className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
      >
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full h-9 px-3 text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400 transition-colors"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      {hint ? (
        <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">{hint}</p>
      ) : null}
    </div>
  );
}

interface PathInputFieldProps {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  hint?: string;
  browseLabel?: string;
  onChange: (value: string) => void;
  onBrowseRequest?: () => void;
}

export function PathInputField({
  id,
  label,
  value,
  placeholder,
  hint,
  browseLabel,
  onChange,
  onBrowseRequest,
}: PathInputFieldProps) {
  const {tr} = useI18n();
  const resolvedBrowseLabel = browseLabel ?? tr('Browse', 'انتخاب');
  return (
    <div className="space-y-1.5">
      <label
        htmlFor={id}
        className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
      >
        {label}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          dir="ltr"
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="flex-1 min-w-0 h-9 px-3 font-mono text-xs rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-[#242429] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-600 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400 transition-colors"
        />
        {onBrowseRequest ? (
          <button
            type="button"
            onClick={onBrowseRequest}
            className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-[#27272D] bg-zinc-50 dark:bg-[#16161B] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#1E1E24] transition-colors whitespace-nowrap shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>{resolvedBrowseLabel}</span>
          </button>
        ) : null}
      </div>
      {hint ? (
        <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">{hint}</p>
      ) : null}
    </div>
  );
}

interface ToggleParameterProps {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function ToggleParameter({
  id,
  label,
  description,
  checked,
  onChange,
}: ToggleParameterProps) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <div className="min-w-0">
        <label
          htmlFor={id}
          className="block text-xs font-medium text-zinc-800 dark:text-zinc-200 cursor-pointer"
        >
          {label}
        </label>
        <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
          {description}
        </p>
      </div>
      <button
        id={id}
        dir="ltr"
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-[#DC4433] ${
          checked
            ? 'bg-[#DC4433] border-[#DC4433]'
            : 'bg-zinc-200 dark:bg-[#222228] border-zinc-300 dark:border-[#32323B]'
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white transition duration-150 mt-[1px] ${
            checked ? 'translate-x-4' : 'translate-x-0.5'
          }`}
        />
      </button>
    </div>
  );
}

interface WaveformSlotProps {
  title: string;
  sourceLabel: string;
  emptyReason: string;
  durationHint?: string;
  onTransportAction?: (action: 'play' | 'stop') => void;
}

export function WaveformSlot({
  title,
  sourceLabel,
  emptyReason,
  durationHint,
  onTransportAction,
}: WaveformSlotProps) {
  const {tr} = useI18n();
  return (
    <div className="studio-panel rounded-xl border border-zinc-200 dark:border-[#242429] bg-white dark:bg-[#111114] p-4">
      <div className="flex items-center justify-between gap-3 mb-2.5">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
            {title}
          </p>
          <p dir="ltr" className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate text-start">
            {sourceLabel}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {durationHint ? (
            <span dir="ltr" className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
              {durationHint}
            </span>
          ) : null}
          {onTransportAction ? (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => onTransportAction('play')}
                aria-label={tr(`Preview ${title}`, `پخش ${title}`)}
                className="w-7 h-7 inline-flex items-center justify-center rounded border border-zinc-200 dark:border-[#27272D] bg-zinc-50 dark:bg-[#18181D] text-zinc-700 dark:text-zinc-300 hover:border-[#DC4433] hover:text-[#DC4433] transition-colors"
              >
                <Play className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => onTransportAction('stop')}
                aria-label={tr(`Stop ${title}`, `توقف ${title}`)}
                className="w-7 h-7 inline-flex items-center justify-center rounded border border-zinc-200 dark:border-[#27272D] bg-zinc-50 dark:bg-[#18181D] text-zinc-700 dark:text-zinc-300 hover:border-zinc-400 transition-colors"
              >
                <Square className="w-3 h-3" />
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <div
        dir="ltr"
        className="relative h-24 rounded-lg border border-zinc-200 dark:border-[#1E1E24] bg-zinc-50 dark:bg-[#070709] flex flex-col items-center justify-center px-4 text-center overflow-hidden"
      >
        <div className="absolute inset-x-0 top-1/4 h-px bg-zinc-200/70 dark:bg-[#16161B]" />
        <div className="absolute inset-x-0 top-1/2 h-px bg-zinc-300 dark:bg-[#27272F]" />
        <div className="absolute inset-x-0 top-3/4 h-px bg-zinc-200/70 dark:bg-[#16161B]" />
        <div className="pointer-events-none absolute left-2 top-1.5 bottom-1.5 flex flex-col justify-between font-mono text-[9px] text-zinc-400 dark:text-zinc-600 tabular-nums">
          <span>0dB</span>
          <span>L/R</span>
          <span>0dB</span>
        </div>
        <p className="relative z-10 text-xs font-medium text-zinc-600 dark:text-zinc-300">
          {emptyReason}
        </p>
        <p className="relative z-10 mt-0.5 text-[11px] text-zinc-400 dark:text-zinc-500">
          {tr(
            'Use the transport buttons for local audio playback',
            'برای پخش فایل صوتی از دکمه‌های پخش و توقف استفاده کنید'
          )}
        </p>
      </div>
    </div>
  );
}

interface ActionDispatchNoticeProps {
  receipt: BridgeDispatchResult | null;
  onDismiss: () => void;
}

export function ActionDispatchNotice({receipt, onDismiss}: ActionDispatchNoticeProps) {
  const {tr} = useI18n();
  const [copied, setCopied] = useState(false);
  if (!receipt) return null;

  // The full receipt text, copyable as-is so it can be sent for diagnosis
  // together with logs/backend.log from the data folder.
  const receiptText = [
    `${receipt.endpointContract}`,
    receipt.summary,
    receipt.timestampIso,
  ].join('\n');
  const copyReceipt = async () => {
    try {
      await navigator.clipboard.writeText(receiptText);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      role={receipt.accepted ? 'status' : 'alert'}
      className={`rounded-lg border px-4 py-3 flex items-start justify-between gap-4 ${
        receipt.accepted
          ? 'border-emerald-500/35 bg-emerald-500/8 dark:bg-[#0D1914]'
          : 'border-[#DC4433]/35 bg-[#DC4433]/8 dark:bg-[#1A1111]'
      }`}
    >
      <div className="flex items-start gap-3 min-w-0">
        <Terminal className="w-4 h-4 text-[#DC4433] mt-0.5 shrink-0" />
        <div className="min-w-0 text-xs space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-zinc-900 dark:text-zinc-100 font-medium">
            <span>
              {receipt.accepted
                ? tr('Backend operation completed', 'عملیات Backend انجام شد')
                : tr('Backend operation failed', 'عملیات Backend ناموفق بود')}
            </span>
            <span aria-hidden="true" className="text-zinc-400">·</span>
            <span dir="ltr" className="font-mono text-[11px] text-[#DC4433]">
              {receipt.endpointContract}
            </span>
          </div>
          <p className="text-zinc-700 dark:text-zinc-300 leading-relaxed select-text whitespace-pre-wrap break-words">
            {receipt.summary}
          </p>
          {!receipt.accepted && (
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {tr(
                'Details are recorded in logs/backend.log in the data folder.',
                'جزئیات در فایل logs/backend.log در پوشه‌ی داده ثبت شده است.'
              )}
            </p>
          )}
        </div>
      </div>
      {!receipt.accepted && (
        <button
          type="button"
          onClick={copyReceipt}
          className="inline-flex items-center gap-1 h-7 px-2 rounded border border-zinc-200 dark:border-[#26262D] text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#1B1B21] shrink-0"
        >
          <Copy className="w-3.5 h-3.5" />
          <span>{copied ? tr('Copied', 'کپی شد') : tr('Copy error', 'کپی خطا')}</span>
        </button>
      )}
      <button
        type="button"
        onClick={onDismiss}
        aria-label={tr('Dismiss dispatch notice', 'بستن اعلان')}
        className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:hover:text-white transition-colors shrink-0"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

interface Phase1ReadinessNoteProps {
  message: string;
}

export function Phase1ReadinessNote({message}: Phase1ReadinessNoteProps) {
  return (
    <div className="flex items-start gap-2.5 rounded-md border border-zinc-200 dark:border-[#202026] bg-zinc-50 dark:bg-[#09090B] px-3.5 py-2.5 text-xs text-zinc-600 dark:text-zinc-400">
      <AlertCircle className="w-4 h-4 text-zinc-400 dark:text-zinc-500 mt-0.5 shrink-0" />
      <span className="leading-relaxed">{message}</span>
    </div>
  );
}
