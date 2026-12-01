"use client";

import { cloneElement, forwardRef, isValidElement, useCallback, useRef, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const control =
  "w-full rounded-xl border border-sand-200 bg-surface px-4 py-3 text-[0.95rem] text-ink placeholder:text-muted/70 transition-colors focus:border-forest-600 focus:outline-none focus:ring-2 focus:ring-forest-600/20 aria-[invalid=true]:border-red-500";

export function Field({
  label,
  error,
  children,
  hint,
  required,
  htmlFor,
  className,
}: {
  label: string;
  error?: string;
  children: ReactNode;
  hint?: string;
  required?: boolean;
  htmlFor: string;
  className?: string;
}) {
  // Tie the control to its error / hint text so screen readers announce them with the field.
  const describedBy = error ? `${htmlFor}-error` : hint ? `${htmlFor}-hint` : undefined;
  const control = isValidElement<Record<string, unknown>>(children)
    ? cloneElement(children, {
        "aria-describedby": describedBy,
        "aria-invalid": error ? true : children.props["aria-invalid"],
        "aria-required": required || undefined,
      })
    : children;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={htmlFor} className="text-sm font-medium text-heading">
        {label}
        {required && <span className="text-red-600"> *</span>}
      </label>
      {control}
      {hint && !error && (
        <p className="text-xs text-muted" id={`${htmlFor}-hint`}>
          {hint}
        </p>
      )}
      {error && (
        <p className="text-xs text-red-600" role="alert" id={`${htmlFor}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...props }, ref) {
  return <input ref={ref} className={cn(control, className)} {...props} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...props }, ref) {
  return <textarea ref={ref} className={cn(control, "min-h-32 resize-y", className)} {...props} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...props }, ref) {
  return (
    <select
      ref={ref}
      className={cn(
        control,
        "appearance-none bg-[url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 20 20%22 fill=%22%235d6b63%22><path d=%22M5 7l5 5 5-5z%22/></svg>')] bg-size-[1.25rem] bg-position-[right_0.75rem_center] bg-no-repeat pe-10 rtl:bg-position-[left_0.75rem_center]",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
});

/** Invisible honeypot field – bots fill it, humans never see it. */
export function Honeypot({ register }: { register: (name: "website") => object }) {
  return (
    // Clipped in place rather than pushed off-screen: a "-left-9999px" offset makes RTL (Arabic) pages scroll sideways.
    <div aria-hidden className="pointer-events-none absolute inset-s-0 top-0 h-px w-px overflow-hidden opacity-0 [clip-path:inset(50%)]">
      <label>
        Website
        <input type="text" tabIndex={-1} autoComplete="off" {...register("website")} />
      </label>
    </div>
  );
}

export function SuccessPanel({ title, text, note, extra }: { title: string; text: string; note?: string; extra?: ReactNode }) {
  return (
    <div role="status" className="rounded-3xl bg-forest-800 p-6 text-center sm:p-10 text-white">
      <span className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-gold-500 text-3xl text-forest-950">✓</span>
      <h2 className="text-3xl">{title}</h2>
      <p className="mt-3 text-white/80">{text}</p>
      {note && <p className="mt-2 font-medium text-white">{note}</p>}
      {extra && <div className="mt-4 font-mono text-gold-400">{extra}</div>}
    </div>
  );
}

/** Maps API field errors (e.g. "customer.email") onto react-hook-form fields. */
export function applyServerErrors(errors: { path: string; message: string }[], setError: (name: never, e: { message: string }) => void) {
  for (const e of errors) if (e.path) setError(e.path as never, { message: e.message });
}

/**
 * Translation key (in the "booking" namespace) for a failed public submission. Every failure shows a
 * message – raw API text is never displayed, and field errors also get a summary in case the
 * offending field is not visible on the current step.
 */
export function failureKey(res: { status: number; errors: unknown[] }): "errorFields" | "errorRateLimited" | "errorNetwork" | "errorGeneric" {
  if (res.errors.length) return "errorFields";
  if (res.status === 429) return "errorRateLimited";
  if (res.status === 0) return "errorNetwork";
  return "errorGeneric";
}

/** Analytics label for a failed submission (no personal data). */
export function failureType(res: { status: number; errors: unknown[] }) {
  return { errorFields: "fields", errorRateLimited: "rate_limited", errorNetwork: "network", errorGeneric: "generic" }[failureKey(res)];
}

/** Guards a submit handler against re-entry (double click / repeated Enter before the button disables). */
export function useSubmitLock() {
  const busy = useRef(false);
  return useCallback(
    <A extends unknown[]>(fn: (...args: A) => Promise<void>) =>
      async (...args: A) => {
        if (busy.current) return;
        busy.current = true;
        try {
          await fn(...args);
        } finally {
          busy.current = false;
        }
      },
    [],
  );
}

const isoToDmy = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");
function dmyToIso(text: string) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (!m) return "";
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : "";
}

/**
 * Date field shown as DD/MM/YYYY on every device (native date inputs follow the browser locale).
 * The form value stays ISO (YYYY-MM-DD); the calendar button opens the native picker.
 */
export function DateInput({
  id,
  value,
  onChange,
  onBlur,
  min,
  ...rest
}: { id: string; value?: string; onChange: (iso: string) => void; onBlur?: () => void; min?: string } & Record<string, unknown>) {
  const pickerRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(isoToDmy(value ?? ""));
  // Re-sync the visible text when the form value changes from outside (reset, picker, auto end date).
  const [seen, setSeen] = useState(value ?? "");
  if ((value ?? "") !== seen) {
    setSeen(value ?? "");
    if ((value ?? "") !== dmyToIso(text)) setText(isoToDmy(value ?? ""));
  }
  const handleText = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, 8);
    const next = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join("/");
    setText(next);
    const iso = dmyToIso(next);
    onChange(iso && (!min || iso >= min) ? iso : "");
  };
  return (
    <div className="relative">
      <input
        {...rest}
        id={id}
        type="text"
        inputMode="numeric"
        placeholder="DD/MM/YYYY"
        autoComplete="off"
        value={text}
        onChange={(event) => handleText(event.target.value)}
        onBlur={onBlur}
        className={cn(control, "pr-12")}
      />
      <button
        type="button"
        aria-label="Open calendar"
        onClick={() => {
          const el = pickerRef.current;
          if (!el) return;
          try { el.showPicker(); } catch { el.focus(); }
        }}
        className="absolute inset-y-0 right-0 flex w-12 items-center justify-center text-muted hover:text-heading"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>
      </button>
      <input
        ref={pickerRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        min={min}
        value={value ?? ""}
        onChange={(event) => { setText(isoToDmy(event.target.value)); onChange(event.target.value); }}
        className="pointer-events-none absolute bottom-0 right-0 h-0 w-0 opacity-0"
      />
    </div>
  );
}
