// MCP client (DESIGN.md §5.5): servers from ~/.myllama/mcp.yaml, in the same shape as Claude
// Desktop's "mcpServers" (command/args/env for stdio, url/headers for streamable HTTP), so a config
// can be copied over. Their tools join the tool loop as mcp__<server>__<tool>, asking first unless
// the server's `policy:` (or a per-tool policy) says otherwise.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import type { McpServerInfo, ToolDef, ToolPolicy } from "@myllama/core";
import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { HOME } from "./config.ts";
import { writeAtomic } from "./projects.ts";
import type { BuiltIn, ToolResult } from "./tools.ts";

export const MCP_FILE = join(HOME, "mcp.yaml");

const ServerSchema = z
  .object({
    command: z.string().min(1).optional(),
    args: z.array(z.union([z.string(), z.number()]).transform(String)).default([]),
    env: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]).transform(String)).default({}),
    cwd: z.string().optional(),
    url: z.string().url().optional(),
    headers: z.record(z.string(), z.string()).default({}),
    /** "stdio" | "http" (inferred from command / url); Claude Desktop's "streamable-http" too */
    type: z.string().optional(),
    enabled: z.boolean().default(true),
    /** default approval for this server's tools (myllama's addition) */
    policy: z.enum(["auto", "ask", "deny"]).default("ask"),
    /** seconds per tool call */
    timeout: z.number().positive().max(3600).default(120),
  })
  .refine((s) => !!s.command !== !!s.url, "give either command (stdio) or url (HTTP)");
export type McpServerConfig = z.infer<typeof ServerSchema>;

const FileSchema = z.object({ mcpServers: z.record(z.string(), z.unknown()).nullable().default({}) }).passthrough();

interface Running {
  name: string;
  config: McpServerConfig | null;
  /** config error for this entry */
  configError?: string;
  key: string;
  status: McpServerInfo["status"];
  error?: string;
  client?: Client;
  close?: () => Promise<void>;
  tools: Array<{ name: string; fullName: string; description: string; inputSchema: Record<string, unknown> }>;
  stderr: string[];
  startedAt?: string;
  version?: string;
}

/** Tool names providers accept: [A-Za-z0-9_-], at most 64 characters. */
export function mcpToolName(server: string, tool: string): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "x";
  const full = `mcp__${clean(server)}__${clean(tool)}`;
  if (full.length <= 64) return full;
  const h = createHash("sha256").update(`${server}/${tool}`).digest("hex").slice(0, 6);
  return `${full.slice(0, 57)}_${h}`;
}

/** An MCP result as text for the model: text parts, resources' text, notes for images. */
export function resultText(r: { content?: unknown; structuredContent?: unknown; toolResult?: unknown }): string {
  const parts: string[] = [];
  for (const c of (Array.isArray(r.content) ? r.content : []) as Array<Record<string, unknown>>) {
    if (c.type === "text" && typeof c.text === "string") parts.push(c.text);
    else if (c.type === "image" || c.type === "audio") parts.push(`[${c.type} (${String(c.mimeType ?? "")}) returned; it can't be shown to the model here]`);
    else if (c.type === "resource" && c.resource && typeof c.resource === "object") {
      const res = c.resource as Record<string, unknown>;
      parts.push(typeof res.text === "string" ? `<resource uri="${String(res.uri ?? "")}">\n${res.text}\n</resource>` : `[resource ${String(res.uri ?? "")}]`);
    } else if (c.type === "resource_link") parts.push(`[link: ${String(c.name ?? "")} ${String(c.uri ?? "")}]`);
  }
  if (!parts.length && r.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent, null, 2));
  if (!parts.length && r.toolResult !== undefined) parts.push(typeof r.toolResult === "string" ? r.toolResult : JSON.stringify(r.toolResult));
  const text = parts.join("\n\n") || "(no output)";
  return text.length > 60_000 ? `${text.slice(0, 60_000)}\n[truncated]` : text;
}

function expandHome(s: string): string {
  return s.startsWith("~/") || s === "~" ? join(homedir(), s.slice(2)) : s;
}

export class Mcp {
  private servers = new Map<string, Running>();
  private fileError: string | null = null;
  private watcher: FSWatcher | null = null;

  constructor(
    private readonly opts: {
      file?: string;
      /** ${keychain:x} / ${env:X} references in env and headers */
      resolve: (ref: string) => string | null;
      onChange?: () => void;
    },
  ) {}

  get file(): string {
    return this.opts.file ?? MCP_FILE;
  }

  /** Read mcp.yaml and start, stop or restart servers to match it. */
  async load(): Promise<void> {
    let entries: Record<string, unknown> = {};
    this.fileError = null;
    if (existsSync(this.file)) {
      try {
        const doc = parseDocument(readFileSync(this.file, "utf8"));
        if (doc.errors.length) throw new Error(doc.errors[0]!.message);
        entries = FileSchema.parse(doc.toJS() ?? {}).mcpServers ?? {};
      } catch (err) {
        this.fileError = `mcp.yaml: ${(err as Error).message}`;
        this.changed();
        return; // keep what's running
      }
    }
    const seen = new Set<string>();
    const starts: Promise<void>[] = [];
    for (const [name, raw] of Object.entries(entries)) {
      seen.add(name);
      const parsed = ServerSchema.safeParse(raw ?? {});
      const config = parsed.success ? parsed.data : null;
      const key = JSON.stringify(raw ?? {});
      const cur = this.servers.get(name);
      if (cur && cur.key === key) continue;
      if (cur) await this.stopOne(cur);
      const r: Running = {
        name,
        config,
        key,
        status: "off",
        tools: [],
        stderr: [],
        configError: parsed.success ? undefined : parsed.error.issues.map((i) => `${i.path.join(".") || name}: ${i.message}`).join("; "),
      };
      if (r.configError) r.status = "error";
      this.servers.set(name, r);
      if (config?.enabled) starts.push(this.startOne(r));
    }
    for (const [name, r] of this.servers) {
      if (!seen.has(name)) {
        await this.stopOne(r);
        this.servers.delete(name);
      }
    }
    this.changed();
    await Promise.all(starts);
  }

  watch(): void {
    this.watcher?.close();
    let t: NodeJS.Timeout | null = null;
    const dir = dirname(this.file);
    if (!existsSync(dir)) return;
    this.watcher = watch(dir, { persistent: false }, (_e, f) => {
      if (f && String(f) !== "mcp.yaml") return;
      if (t) clearTimeout(t);
      t = setTimeout(() => void this.load(), 300);
    });
  }

  private changed(): void {
    this.opts.onChange?.();
  }

  private async startOne(r: Running): Promise<void> {
    const c = r.config;
    if (!c) return;
    r.status = "starting";
    r.error = undefined;
    r.stderr = [];
    this.changed();
    const client = new Client({ name: "myllama", version: "0.1" });
    try {
      const sub = (v: string) => (v.includes("${") ? (this.opts.resolve(v) ?? "") : v);
      if (c.command) {
        const transport = new StdioClientTransport({
          command: expandHome(c.command),
          args: c.args.map(expandHome),
          env: { ...getDefaultEnvironment(), ...Object.fromEntries(Object.entries(c.env).map(([k, v]) => [k, sub(v)])) },
          cwd: c.cwd ? expandHome(c.cwd) : undefined,
          stderr: "pipe",
        });
        transport.stderr?.on("data", (b: Buffer) => {
          for (const line of b.toString().split("\n")) if (line.trim()) r.stderr.push(line.slice(0, 500));
          if (r.stderr.length > 60) r.stderr.splice(0, r.stderr.length - 60);
        });
        await client.connect(transport, { timeout: 60_000 });
      } else {
        const headers = Object.fromEntries(Object.entries(c.headers).map(([k, v]) => [k, sub(v)]));
        await client.connect(new StreamableHTTPClientTransport(new URL(c.url!), { requestInit: { headers } }), { timeout: 30_000 });
      }
      r.client = client;
      r.close = () => client.close();
      client.onclose = () => {
        if (r.client !== client) return;
        r.client = undefined;
        r.status = "error";
        r.error = r.stderr.at(-1) ? `stopped: ${r.stderr.at(-1)}` : "the server stopped";
        this.changed();
      };
      const v = client.getServerVersion();
      r.version = v ? `${v.name} ${v.version}` : undefined;
      await this.refreshTools(r);
      r.status = "ready";
      r.startedAt = new Date().toISOString();
      // tools/list_changed: re-read the list
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        await this.refreshTools(r).catch(() => undefined);
        this.changed();
      });
    } catch (err) {
      r.status = "error";
      const msg = (err as Error).message;
      r.error = /ENOENT/.test(msg) ? `${c.command} wasn't found (is it installed and on PATH?)` : msg + (r.stderr.length ? ` — ${r.stderr.at(-1)}` : "");
      await client.close().catch(() => undefined);
      r.client = undefined;
    }
    this.changed();
  }

  private async refreshTools(r: Running): Promise<void> {
    const out: Running["tools"] = [];
    let cursor: string | undefined;
    do {
      const page = await r.client!.listTools(cursor ? { cursor } : undefined, { timeout: 30_000 });
      for (const t of page.tools) {
        out.push({
          name: t.name,
          fullName: mcpToolName(r.name, t.name),
          description: (t.description ?? t.title ?? "").trim(),
          inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: "object", properties: {} },
        });
      }
      cursor = page.nextCursor;
    } while (cursor && out.length < 500);
    r.tools = out;
  }

  private async stopOne(r: Running): Promise<void> {
    const close = r.close;
    r.client = undefined;
    r.close = undefined;
    r.status = "off";
    r.tools = [];
    await close?.().catch(() => undefined);
  }

  async restart(name: string): Promise<boolean> {
    const r = this.servers.get(name);
    if (!r?.config) return false;
    await this.stopOne(r);
    this.changed();
    if (r.config.enabled) await this.startOne(r);
    return true;
  }

  /** Turn a server on or off in mcp.yaml (comments kept); the watcher picks it up. */
  async setEnabled(name: string, enabled: boolean): Promise<void> {
    const doc = parseDocument(existsSync(this.file) ? readFileSync(this.file, "utf8") : "mcpServers: {}\n");
    if (!doc.hasIn(["mcpServers", name])) throw new Error(`no server named ${name}`);
    doc.setIn(["mcpServers", name, "enabled"], enabled);
    writeAtomic(this.file, doc.toString());
    await this.load();
  }

  /** Add a server to mcp.yaml (for "paste from Claude Desktop"). */
  async addServers(servers: Record<string, unknown>): Promise<string[]> {
    const doc = parseDocument(existsSync(this.file) ? readFileSync(this.file, "utf8") : "# MCP servers (same shape as Claude Desktop's mcpServers)\nmcpServers: {}\n");
    if (!doc.has("mcpServers") || doc.get("mcpServers") === null) doc.set("mcpServers", doc.createNode({}));
    const added: string[] = [];
    for (const [name, cfg] of Object.entries(servers)) {
      if (!/^[\w.-]{1,40}$/.test(name)) throw new Error(`"${name}" isn't a usable server name`);
      const parsed = ServerSchema.safeParse(cfg);
      if (!parsed.success) throw new Error(`${name}: ${parsed.error.issues[0]?.message}`);
      if (doc.hasIn(["mcpServers", name])) throw new Error(`a server named ${name} exists already`);
      doc.setIn(["mcpServers", name], doc.createNode(cfg));
      added.push(name);
    }
    writeAtomic(this.file, doc.toString());
    await this.load();
    return added;
  }

  async close(): Promise<void> {
    this.watcher?.close();
    await Promise.all([...this.servers.values()].map((r) => this.stopOne(r)));
  }

  list(policies: Record<string, ToolPolicy>): { file: string; exists: boolean; error: string | null; servers: McpServerInfo[] } {
    return {
      file: this.file,
      exists: existsSync(this.file),
      error: this.fileError,
      servers: [...this.servers.values()].map((r) => ({
        name: r.name,
        transport: r.config?.url ? "http" : "stdio",
        target: r.config ? (r.config.url ?? [r.config.command, ...r.config.args].join(" ")) : "",
        enabled: r.config?.enabled ?? false,
        status: r.status,
        error: r.configError ?? r.error,
        version: r.version,
        policy: r.config?.policy ?? "ask",
        tools: r.tools.map((t) => ({ name: t.name, fullName: t.fullName, description: t.description, policy: policies[t.fullName] ?? r.config?.policy ?? "ask" })),
        stderr: r.stderr.slice(-20),
      })),
    };
  }

  /** Tools of ready servers, by full name. */
  private find(fullName: string): { r: Running; t: Running["tools"][number] } | null {
    for (const r of this.servers.values()) {
      if (r.status !== "ready") continue;
      const t = r.tools.find((x) => x.fullName === fullName);
      if (t) return { r, t };
    }
    return null;
  }

  /** Tool definitions for the selected servers (by name) or tools (by full name). */
  defs(selected: Iterable<string>): ToolDef[] {
    const want = new Set(selected);
    const out: ToolDef[] = [];
    for (const r of this.servers.values()) {
      if (r.status !== "ready") continue;
      for (const t of r.tools)
        if (want.has(`mcp:${r.name}`) || want.has(t.fullName))
          out.push({ name: t.fullName, description: `${t.description || t.name} (MCP server “${r.name}”)`.slice(0, 1024), parameters: t.inputSchema });
    }
    return out;
  }

  /** The default approval for a tool (the server's policy). */
  defaultPolicy(fullName: string): ToolPolicy | undefined {
    return this.find(fullName)?.r.config?.policy;
  }

  /** A tool in the shape the loop runs. */
  tool(fullName: string): BuiltIn | undefined {
    const f = this.find(fullName);
    if (!f) return undefined;
    const { r, t } = f;
    return {
      info: { name: fullName, title: `${r.name}: ${t.name}`, description: t.description },
      def: { name: fullName, description: t.description, parameters: t.inputSchema },
      run: async (args, ctx): Promise<ToolResult> => {
        const client = r.client;
        if (!client) return { content: `The MCP server ${r.name} isn't running.`, summary: `${r.name} isn't running`, isError: true };
        const res = await client.callTool({ name: t.name, arguments: args }, undefined, { signal: ctx.signal, timeout: (r.config?.timeout ?? 120) * 1000 });
        const text = resultText(res as Parameters<typeof resultText>[0]);
        const isError = !!(res as { isError?: boolean }).isError;
        return { content: text, summary: `${r.name} · ${t.name}${isError ? " failed" : ""}`, isError };
      },
    };
  }
}

/** A Claude Desktop config (or a part of it) pasted in: its mcpServers. */
export function parseDesktopConfig(text: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("paste JSON, e.g. from claude_desktop_config.json");
  }
  const obj = data as Record<string, unknown>;
  const servers = (obj.mcpServers ?? obj) as Record<string, unknown>;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) throw new Error("no mcpServers in it");
  return servers;
}

export const MCP_EXAMPLE = stringify({
  mcpServers: {
    filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Documents"], enabled: false },
  },
});
