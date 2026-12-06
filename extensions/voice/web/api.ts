// The voice extension's endpoints (/api/ext/voice) and the settings it changes (config.yaml voice:).
import type { SettingsOp, SettingsView, Transcript } from "@myllama/core";
import type { VoiceStatus } from "../types.ts";
import { json, request } from "@myllama/ui/request";

export const api = {
  voice: () => request<VoiceStatus>("/api/ext/voice"),
  transcribe: (audio: Blob, signal?: AbortSignal) => {
    const form = new FormData();
    form.append("audio", audio, `recording.${audio.type.includes("mp4") ? "m4a" : audio.type.includes("ogg") ? "ogg" : "webm"}`);
    return request<Transcript>("/api/ext/voice/transcribe", { method: "POST", body: form, signal });
  },
  settings: () => request<SettingsView>("/api/settings"),
  patchSettings: (file: "config", ops: SettingsOp[]) => request<SettingsView>(`/api/settings/${file}`, json("PATCH", { ops })),
};
