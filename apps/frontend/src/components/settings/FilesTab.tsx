// The Files tab: the config files in the editor.
import { MarkdownEditor } from "@myllama/editor";
import type { ConfigFileName, SettingsView } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../api.ts";
import { btn, btnPrimary } from "../ui/ui.tsx";
import { ErrorNote, useSettingsAction } from "./settingsKit.tsx";

export function FilesTab({ view }: { view: SettingsView }) {
  const [name, setName] = useState<ConfigFileName>("config");
  const raw = useQuery({ queryKey: ["settings-raw", name], queryFn: () => api.rawSettings(name) });
  const [text, setText] = useState("");
  const { run, error, busy } = useSettingsAction();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (raw.data) setText(raw.data.text);
  }, [raw.data]);
  const file = view.files.find((f) => f.name === name)!;
  const dirty = raw.data !== undefined && text !== raw.data.text;
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        {view.files.map((f) => (
          <button
            key={f.name}
            type="button"
            onClick={() => setName(f.name)}
            className={`rounded-lg px-3 py-1.5 text-sm ${f.name === name ? "bg-neutral-200 dark:bg-neutral-800" : "hover:bg-neutral-100 dark:hover:bg-neutral-900"}`}
          >
            {f.name}.yaml {f.error && <span className="text-red-600">•</span>}
          </button>
        ))}
      </div>
      <div className="mb-2 text-xs text-neutral-500">
        <code>{file.path}</code> {file.exists ? "" : "(not created yet: defaults apply)"}
      </div>
      {file.error && (
        <div className="mb-3">
          <ErrorNote>This file has an error, so its last valid version is still in use: {file.error}</ErrorNote>
        </div>
      )}
      {/* YAML highlighting (M33); saving checks the file against its schema and names the line of each problem */}
      <div className="h-[50vh]" role="group" aria-label={`${name}.yaml`}>
        <MarkdownEditor
          key={name}
          className="h-full"
          language="yaml"
          value={text}
          onChange={(t) => {
            setText(t);
            setSaved(false);
          }}
          outline={false}
        />
      </div>
      {error && (
        <div className="mt-2">
          <ErrorNote>Not saved: {error}</ErrorNote>
        </div>
      )}
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          className={btnPrimary}
          disabled={!dirty || busy}
          onClick={async () => {
            if (await run(() => api.putRawSettings(name, text))) {
              setSaved(true);
              void raw.refetch();
            }
          }}
        >
          Save
        </button>
        <button type="button" className={btn} disabled={!dirty} onClick={() => raw.data && setText(raw.data.text)}>
          Revert
        </button>
        {saved && !dirty && <span className="text-sm text-green-700 dark:text-green-400">Saved</span>}
        <span className="text-xs text-neutral-500">Checked before saving: a problem names its line.</span>
      </div>
    </div>
  );
}
