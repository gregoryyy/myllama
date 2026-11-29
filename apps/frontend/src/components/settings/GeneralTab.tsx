// The General tab: every config.yaml setting, drawn from its schema.
import { type ModelInfo, type SettingsView } from "@myllama/core";
import { api } from "../../api.ts";
import { ErrorNote, type JsonSchema, SchemaField, Section, getIn, useSettingsAction } from "./settingsKit.tsx";

export function GeneralTab({ view, models }: { view: SettingsView; models: ModelInfo[] }) {
  const { run, error } = useSettingsAction();
  const schema = view.configSchema as JsonSchema;
  const set = (path: string[], value: unknown) =>
    void run(() => api.patchSettings("config", [value === undefined ? { path, delete: true } : { path, value }]));
  return (
    <div>
      {error && (
        <div className="mb-4">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      {Object.entries(schema.properties ?? {}).map(([key, sec]) =>
        sec.properties ? (
          <Section key={key} title={sec.title ?? key} description={sec.description}>
            {Object.entries(sec.properties).map(([field, fs]) => (
              <SchemaField key={field} path={[key, field]} schema={fs} value={getIn(view.config, [key, field])} models={models} onSet={set} />
            ))}
          </Section>
        ) : null,
      )}
      <p className="text-xs text-neutral-500">
        Saved to <code className="break-all">{view.files.find((f) => f.name === "config")?.path}</code>. Other sections in that file are kept as they are.
      </p>
    </div>
  );
}
