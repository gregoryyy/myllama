// Shared pieces of the settings tabs: saving with error reporting, sections and fields, inputs.
import { type ModelInfo, type SettingsView } from "@myllama/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { IconAlert } from "../ui/icons.tsx";
import { ModelPicker } from "../chat/ModelPicker.tsx";

export const input =
  "w-full rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-900 dark:focus:border-neutral-500";

/** Wraps settings mutations: updates the cache with the returned view, reports errors. */
export function useSettingsAction() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<SettingsView>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const view = await fn();
      qc.setQueryData(["settings"], view);
      void qc.invalidateQueries({ queryKey: ["models"] });
      void qc.invalidateQueries({ queryKey: ["info"] });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { run, error, setError, busy };
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
      <IconAlert size={16} className="mt-0.5 shrink-0" />
      <span className="break-words">{children}</span>
    </div>
  );
}

export function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="text-base font-semibold">{title}</h2>
      {description && <p className="mt-0.5 text-sm text-neutral-500">{description}</p>}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

export function Field({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[14rem_1fr] sm:gap-4">
      <div>
        <div className="text-sm font-medium">{label}</div>
        {description && <div className="text-xs text-neutral-500">{description}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Text/number input that saves on blur or Enter, only when changed. */
export function CommitInput({
  value,
  onCommit,
  type = "text",
  placeholder,
  ariaLabel,
}: {
  value: string;
  onCommit: (v: string) => void;
  type?: "text" | "number" | "url";
  placeholder?: string;
  ariaLabel: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <input
      aria-label={ariaLabel}
      className={input}
      type={type}
      value={draft}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setDraft(value);
      }}
    />
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${checked ? "bg-blue-600" : "bg-neutral-300 dark:bg-neutral-600"}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${checked ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

// ---------------------------------------------------------------- General (schema-driven)

export interface JsonSchema {
  type?: string | string[];
  title?: string;
  description?: string;
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  widget?: string;
}

export function getIn(obj: unknown, path: string[]): unknown {
  return path.reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

export function SchemaField({
  path,
  schema,
  value,
  models,
  onSet,
}: {
  path: string[];
  schema: JsonSchema;
  value: unknown;
  models: ModelInfo[];
  onSet: (path: string[], value: unknown) => void;
}) {
  const label = schema.title ?? path.at(-1)!;
  let control: ReactNode;
  if (schema.widget === "model") {
    control = (
      <div className="rounded-lg border border-neutral-200 dark:border-neutral-700">
        <ModelPicker models={models} value={(value as string) ?? null} onChange={(ref) => onSet(path, ref)} placement="down" />
      </div>
    );
  } else if (schema.enum) {
    control = (
      <select aria-label={label} className={input} value={String(value ?? schema.default ?? "")} onChange={(e) => onSet(path, e.target.value)}>
        {schema.enum.map((v) => (
          <option key={String(v)} value={String(v)}>
            {String(v)}
          </option>
        ))}
      </select>
    );
  } else if (schema.type === "boolean") {
    control = <Toggle label={label} checked={Boolean(value ?? schema.default)} onChange={(v) => onSet(path, v)} />;
  } else if (schema.type === "integer" || schema.type === "number") {
    control = (
      <CommitInput
        ariaLabel={label}
        type="number"
        value={String(value ?? schema.default ?? "")}
        onCommit={(v) => onSet(path, v === "" ? undefined : schema.type === "integer" ? Math.round(Number(v)) : Number(v))}
      />
    );
  } else {
    control = <CommitInput ariaLabel={label} value={String(value ?? "")} onCommit={(v) => onSet(path, v === "" ? undefined : v)} />;
  }
  return (
    <Field label={label} description={schema.description}>
      {control}
    </Field>
  );
}
