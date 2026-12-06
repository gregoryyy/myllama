// Ollama model management (DESIGN.md §1.2, M7): installed and running models, pull with progress,
// delete, copy/rename, create a variant from a Modelfile, load and unload. Pulls run as server-side
// jobs, so they keep going when the page is closed; progress goes out as live events.
import { randomUUID } from "node:crypto";
import type { OllamaInstalled, OllamaModelDetail, OllamaPullJob, OllamaRunning } from "@myllama/core";
import { broadcast } from "@myllama/kernel/events";

/** Modelfile text → the structured fields /api/create takes (newer Ollama rejects `modelfile`). */
export function parseModelfile(text: string): {
  from?: string;
  parameters: Record<string, number | string | boolean | Array<number | string>>;
  system?: string;
  template?: string;
  license?: string;
  messages: Array<{ role: string; content: string }>;
  adapters?: string[];
  errors: string[];
} {
  const out: ReturnType<typeof parseModelfile> = { parameters: {}, messages: [], errors: [] };
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(\w+)\s*(.*)$/.exec(line);
    if (!m) continue;
    const cmd = m[1]!.toUpperCase();
    let arg = m[2]!;
    // """multi-line""" values
    if (arg.startsWith('"""')) {
      let body = arg.slice(3);
      if (body.includes('"""')) body = body.slice(0, body.indexOf('"""'));
      else {
        const parts = [body];
        while (++i < lines.length) {
          const l = lines[i]!;
          const end = l.indexOf('"""');
          if (end >= 0) {
            parts.push(l.slice(0, end));
            break;
          }
          parts.push(l);
        }
        body = parts.join("\n").replace(/^\n/, "");
      }
      arg = body;
    } else if (/^".*"$/.test(arg)) arg = arg.slice(1, -1);
    switch (cmd) {
      case "FROM":
        out.from = arg.trim();
        break;
      case "PARAMETER": {
        const pm = /^(\w+)\s+([\s\S]+)$/.exec(arg.trim());
        if (!pm) {
          out.errors.push(`line ${i + 1}: PARAMETER needs a name and a value`);
          break;
        }
        const key = pm[1]!;
        let v: number | string | boolean = pm[2]!.trim().replace(/^"([\s\S]*)"$/, "$1");
        if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
        else if (v === "true" || v === "false") v = v === "true";
        const cur = out.parameters[key];
        // stop (and other repeatable parameters) collect into a list
        if (key === "stop") out.parameters[key] = [...(Array.isArray(cur) ? cur : cur !== undefined ? [cur as string] : []), String(v)];
        else out.parameters[key] = v;
        break;
      }
      case "SYSTEM":
        out.system = arg;
        break;
      case "TEMPLATE":
        out.template = arg;
        break;
      case "LICENSE":
        out.license = arg;
        break;
      case "ADAPTER":
        (out.adapters ??= []).push(arg.trim());
        break;
      case "MESSAGE": {
        const mm = /^(system|user|assistant)\s+([\s\S]*)$/i.exec(arg);
        if (mm) out.messages.push({ role: mm[1]!.toLowerCase(), content: mm[2]!.replace(/^"([\s\S]*)"$/, "$1") });
        else out.errors.push(`line ${i + 1}: MESSAGE needs a role (system, user, assistant) and text`);
        break;
      }
      default:
        out.errors.push(`line ${i + 1}: unknown instruction ${cmd}`);
    }
  }
  if (!out.from) out.errors.push("FROM is required (the model to start from)");
  return out;
}

/** "num_ctx   8192\nstop  \"<x>\"" (from /api/show) → PARAMETER lines. */
export function parameterLines(parameters: string | undefined): string[] {
  return (parameters ?? "")
    .split("\n")
    .map((l) => /^(\w+)\s+(.+)$/.exec(l.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => `PARAMETER ${m[1]} ${m[2]!.trim()}`);
}

export class OllamaAdmin {
  private jobs = new Map<string, OllamaPullJob & { abort: AbortController }>();

  constructor(
    private readonly baseUrl: () => string | null,
    private readonly onModelsChanged: () => void,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private url(path: string): string {
    const b = this.baseUrl();
    if (!b) throw new Error("Ollama is not configured");
    return `${b.replace(/\/+$/, "")}${path}`;
  }

  private async call<T>(path: string, init?: RequestInit & { timeoutMs?: number }): Promise<T> {
    const res = await this.fetchImpl(this.url(path), {
      ...init,
      headers: { "content-type": "application/json", ...init?.headers },
      signal: init?.signal ?? AbortSignal.timeout(init?.timeoutMs ?? 15_000),
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) throw new Error((body as { error?: string } | null)?.error ?? `Ollama HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
    return body as T;
  }

  async installed(): Promise<OllamaInstalled[]> {
    const tags = await this.call<{
      models: Array<{ name: string; size: number; digest: string; modified_at: string; capabilities?: string[]; details?: Record<string, unknown> }>;
    }>("/api/tags");
    return tags.models
      .map((m) => ({
        name: m.name,
        size: m.size,
        digest: m.digest,
        modifiedAt: m.modified_at,
        capabilities: m.capabilities ?? [],
        family: (m.details?.family as string) || undefined,
        parameterSize: (m.details?.parameter_size as string) || undefined,
        quantization: (m.details?.quantization_level as string) || undefined,
        format: (m.details?.format as string) || undefined,
        parent: (m.details?.parent_model as string) || undefined,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async running(): Promise<OllamaRunning[]> {
    const ps = await this.call<{ models: Array<{ name: string; size: number; size_vram?: number; expires_at?: string; context_length?: number }> }>("/api/ps");
    return ps.models.map((m) => ({ name: m.name, size: m.size, sizeVram: m.size_vram ?? 0, expiresAt: m.expires_at, contextLength: m.context_length }));
  }

  async show(name: string): Promise<OllamaModelDetail> {
    const d = await this.call<{
      parameters?: string;
      system?: string;
      template?: string;
      license?: string;
      capabilities?: string[];
      details?: Record<string, unknown>;
      model_info?: Record<string, unknown>;
      modified_at?: string;
    }>("/api/show", { method: "POST", body: JSON.stringify({ model: name }) });
    const ctx = Object.entries(d.model_info ?? {}).find(([k]) => k.endsWith(".context_length"))?.[1];
    const params = parameterLines(d.parameters);
    const base = name.replace(/:latest$/, "");
    // a starting point for a variant: same base, its parameters, its system prompt
    const modelfile = [
      `FROM ${name}`,
      "",
      "# Parameters override the base model's. num_ctx sets the context window Ollama loads it with.",
      ...(params.some((p) => p.startsWith("PARAMETER num_ctx ")) ? [] : [`# PARAMETER num_ctx ${typeof ctx === "number" ? Math.min(ctx, 32768) : 8192}`]),
      ...params,
      "",
      d.system ? `SYSTEM """${d.system}"""` : '# SYSTEM """You are …"""',
      "",
    ].join("\n");
    return {
      name,
      suggestedName: `${base.split(":")[0]}-custom`,
      contextLength: typeof ctx === "number" ? ctx : undefined,
      parameters: params,
      system: d.system ?? null,
      template: d.template ?? null,
      license: d.license ? d.license.slice(0, 4000) : null,
      capabilities: d.capabilities ?? [],
      details: d.details ?? {},
      modelfile,
    };
  }

  async remove(name: string): Promise<void> {
    await this.call("/api/delete", { method: "DELETE", body: JSON.stringify({ model: name }) });
    this.onModelsChanged();
  }

  async copy(source: string, destination: string): Promise<void> {
    await this.call("/api/copy", { method: "POST", body: JSON.stringify({ source, destination }) });
    this.onModelsChanged();
  }

  /** Copy, then delete the original. */
  async rename(source: string, destination: string): Promise<void> {
    await this.copy(source, destination);
    await this.remove(source);
  }

  async create(name: string, modelfile: string): Promise<void> {
    const p = parseModelfile(modelfile);
    if (p.errors.length) throw new Error(p.errors.join("; "));
    const body: Record<string, unknown> = { model: name, from: p.from, stream: false };
    if (Object.keys(p.parameters).length) body.parameters = p.parameters;
    if (p.system !== undefined) body.system = p.system;
    if (p.template !== undefined) body.template = p.template;
    if (p.license !== undefined) body.license = p.license;
    if (p.messages.length) body.messages = p.messages;
    if (p.adapters) body.adapters = Object.fromEntries(p.adapters.map((a, i) => [`adapter${i}`, a]));
    await this.call("/api/create", { method: "POST", body: JSON.stringify(body), timeoutMs: 15 * 60_000 });
    this.onModelsChanged();
  }

  /** Load into memory (keep_alive as configured) by sending an empty request. */
  async load(name: string, keepAlive?: string): Promise<void> {
    await this.call("/api/generate", {
      method: "POST",
      body: JSON.stringify({ model: name, prompt: "", stream: false, ...(keepAlive ? { keep_alive: keepAlive } : {}) }),
      timeoutMs: 5 * 60_000,
    });
  }

  async unload(name: string): Promise<void> {
    await this.call("/api/generate", { method: "POST", body: JSON.stringify({ model: name, prompt: "", keep_alive: 0, stream: false }), timeoutMs: 60_000 });
  }

  // ----- pulls

  pulls(): OllamaPullJob[] {
    return [...this.jobs.values()].map(({ abort: _a, ...j }) => j);
  }

  private publish(job: OllamaPullJob): void {
    const { abort: _a, ...plain } = job as OllamaPullJob & { abort?: AbortController };
    broadcast({ type: "ollama_pull", job: plain });
  }

  pull(name: string): OllamaPullJob {
    const existing = [...this.jobs.values()].find((j) => j.name === name && j.status === "running");
    if (existing) return existing;
    const abort = new AbortController();
    const job: OllamaPullJob & { abort: AbortController } = {
      id: randomUUID(),
      name,
      status: "running",
      phase: "starting",
      completed: 0,
      total: 0,
      startedAt: new Date().toISOString(),
      abort,
    };
    this.jobs.set(job.id, job);
    void this.runPull(job);
    return job;
  }

  cancel(id: string): boolean {
    const j = this.jobs.get(id);
    if (!j) return false;
    if (j.status === "running") j.abort.abort();
    else this.jobs.delete(id);
    return true;
  }

  private async runPull(job: OllamaPullJob & { abort: AbortController }): Promise<void> {
    let lastSent = 0;
    // layers download separately; sum them for one progress bar
    const layers = new Map<string, { total: number; completed: number }>();
    try {
      const res = await this.fetchImpl(this.url("/api/pull"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: job.name, stream: true }),
        signal: job.abort.signal,
      });
      if (!res.ok || !res.body) {
        const t = await res.text().catch(() => "");
        let msg = `Ollama HTTP ${res.status}`;
        try {
          msg = (JSON.parse(t) as { error?: string }).error ?? msg;
        } catch {
          /* keep */
        }
        throw new Error(msg);
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const ev = JSON.parse(line) as { status?: string; digest?: string; total?: number; completed?: number; error?: string };
          if (ev.error) throw new Error(ev.error);
          job.phase = ev.status ?? job.phase;
          if (ev.digest && ev.total) layers.set(ev.digest, { total: ev.total, completed: ev.completed ?? 0 });
          job.total = [...layers.values()].reduce((n, l) => n + l.total, 0);
          job.completed = [...layers.values()].reduce((n, l) => n + l.completed, 0);
          if (Date.now() - lastSent > 400) {
            this.publish(job);
            lastSent = Date.now();
          }
        }
      }
      job.status = "done";
      job.phase = "success";
      this.onModelsChanged();
    } catch (err) {
      job.status = job.abort.signal.aborted ? "cancelled" : "error";
      job.error = job.abort.signal.aborted ? undefined : (err as Error).message;
    }
    job.finishedAt = new Date().toISOString();
    this.publish(job);
    // finished jobs stay listed for a while
    setTimeout(() => this.jobs.delete(job.id), 10 * 60_000).unref?.();
  }
}
