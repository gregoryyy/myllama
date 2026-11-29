// Settings pieces that need the app (the model picker); the rest is in @myllama/ui/settingsKit.
// Shared pieces of the settings tabs: saving with error reporting, sections and fields, inputs.
import { type ModelInfo, type SettingsView } from "@myllama/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { ModelPicker } from "../chat/ModelPicker.tsx";

export * from "@myllama/ui/settingsKit";
import { Field, Toggle, CommitInput, input } from "@myllama/ui/settingsKit";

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
