// Shared UI primitives: the Switch toggle, the select and file controls, and the common button/input
// class strings.
import type { ReactNode, SelectHTMLAttributes } from "react";
import { IconChevronDown } from "./icons.tsx";

/** a button in a message's action row (copy, read aloud, star…) */
export const messageAction =
  "rounded-md p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800 disabled:pointer-events-none disabled:opacity-40 dark:hover:bg-neutral-800 dark:hover:text-neutral-200";

export const btn =
  "rounded-lg border border-neutral-200 px-3 py-1.5 text-sm hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800";
export const btnPrimary =
  "rounded-lg bg-neutral-900 px-3 py-1.5 text-sm text-white hover:bg-neutral-700 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300";
export const btnSm =
  "rounded-lg border border-neutral-200 px-2.5 py-1 text-sm hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800";
export const btnPrimarySm =
  "rounded-lg bg-neutral-900 px-2.5 py-1 text-sm text-white hover:bg-neutral-700 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900";
export const input =
  "rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-900";

export function Switch({
  on,
  onChange,
  label,
  disabled,
  className = "",
  stopPropagation,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
  stopPropagation?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation();
        onChange(!on);
      }}
      className={`relative ${className} h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40 ${on ? "bg-neutral-900 dark:bg-neutral-100" : "bg-neutral-300 dark:bg-neutral-600"}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all dark:bg-neutral-900 ${on ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

/** A select drawn like the app's inputs (not the browser's own), with a chevron on the right. */
export function Select({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { children: ReactNode }) {
  return (
    <span className={`relative inline-flex min-w-0 ${className}`}>
      <select
        {...rest}
        className="w-full min-w-0 appearance-none truncate rounded-lg border border-neutral-200 bg-white py-1 pl-2.5 pr-7 text-sm outline-none hover:border-neutral-300 focus:border-neutral-400 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:hover:border-neutral-600 dark:focus:border-neutral-500"
      >
        {children}
      </select>
      <IconChevronDown size={14} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400" />
    </span>
  );
}

/** Picking a file with a button of the app's own (not the browser's "Choose File"), and the name of the one picked. */
export function FilePicker({
  label,
  accept,
  file,
  onChange,
  disabled,
}: {
  label: string;
  accept?: string;
  file: File | null;
  onChange: (f: File | null) => void;
  disabled?: boolean;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <label className={`${btnSm} shrink-0 cursor-pointer focus-within:border-neutral-400 ${disabled ? "pointer-events-none opacity-40" : ""}`}>
        {label}
        {/* keyed so that clearing the file lets the same file be picked again */}
        <input
          key={file ? "picked" : "empty"}
          type="file"
          accept={accept}
          disabled={disabled}
          className="sr-only"
          onChange={(e) => onChange(e.target.files?.[0] ?? null)}
        />
      </label>
      <span className="min-w-0 truncate text-sm text-neutral-500" title={file?.name}>
        {file ? file.name : "No file picked"}
      </span>
    </span>
  );
}
