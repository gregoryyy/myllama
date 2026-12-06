// Where a notebook's Python runs: Pyodide in a Web Worker inside a hidden iframe that is sandboxed
// without same-origin. Its CSP lets it load Pyodide and packages from the CDN and nothing else, so code in
// a cell can't reach myllama's API, your files or the network; it gets only the files handed in, which
// the app reads and posts to it. One kernel per notebook, kept while the page is open (variables carry
// over between cells, like Jupyter).
import type { CellOutput } from "./cells.ts";

export const PYODIDE_VERSION = "314.0.8";
const INDEX = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

/** Python run once at start: how a cell's value and charts are turned into outputs. */
const PY_SETUP = String.raw`
import os, sys, io, base64, traceback, warnings
os.environ["MPLBACKEND"] = "AGG"
warnings.filterwarnings("ignore", message=".*non-interactive.*")
from pyodide.code import eval_code_async

def _ml_value(v):
    if v is None:
        return None
    pd = sys.modules.get("pandas")
    if pd is not None:
        if isinstance(v, pd.Series):
            v = v.to_frame()
        if isinstance(v, pd.DataFrame):
            head = v.head(200)
            cols = [""] + [str(c) for c in head.columns]
            rows = [[str(i)] + [str(x) for x in row] for i, row in zip(head.index, head.itertuples(index=False))]
            return {"table": {"columns": cols, "rows": rows, "total": int(len(v))}}
    return {"text": repr(v)}

def _ml_figures():
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return []
    out = []
    for n in plt.get_fignums():
        buf = io.BytesIO()
        plt.figure(n).savefig(buf, format="png", dpi=100, bbox_inches="tight")
        out.append(base64.b64encode(buf.getvalue()).decode())
    plt.close("all")
    return out

def _ml_error(e, src):
    # the cell's own lines (Python can't show them: the code didn't come from a file)
    lines = src.splitlines()
    frames = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == "<exec>" and 0 < (f.lineno or 0) <= len(lines)]
    where = "".join(f"  line {f.lineno}: {lines[f.lineno - 1].strip()}\n" for f in frames[-3:])
    return where + "".join(traceback.format_exception_only(type(e), e))

async def _ml_run(src):
    try:
        v = await eval_code_async(src, globals(), return_mode="last_expr", filename="<exec>")
        return {"result": _ml_value(v), "images": _ml_figures()}
    except BaseException as e:
        return {"error": _ml_error(e, src), "images": _ml_figures()}
`;

/** The worker: loads Pyodide on the first message, then runs cells one at a time. */
const WORKER = `
const INDEX = ${JSON.stringify(INDEX)};
const SETUP = ${JSON.stringify(PY_SETUP)};
let py = null;
let current = null;
async function boot() {
  postMessage({ type: "status", text: "Loading Python…" });
  importScripts(INDEX + "pyodide.js");
  py = await loadPyodide({
    indexURL: INDEX,
    stdout: (s) => postMessage({ type: "out", id: current, stream: "stdout", text: s + "\\n" }),
    stderr: (s) => postMessage({ type: "out", id: current, stream: "stderr", text: s + "\\n" }),
  });
  await py.runPythonAsync(SETUP);
  postMessage({ type: "status", text: "" });
}
let queue = Promise.resolve();
self.onmessage = (e) => {
  const m = e.data;
  queue = queue.then(async () => {
    try {
      if (!py) await boot();
      if (m.type === "files") {
        py.FS.mkdirTree("/data");
        for (const f of m.files) py.FS.writeFile("/data/" + f.name, new Uint8Array(f.data));
        postMessage({ type: "done", id: m.id });
      } else if (m.type === "run") {
        current = m.id;
        await py.loadPackagesFromImports(m.code, { messageCallback: (t) => postMessage({ type: "status", text: t }) });
        postMessage({ type: "status", text: "" });
        const fn = py.globals.get("_ml_run");
        const r = await fn(m.code);
        const out = r.toJs({ dict_converter: Object.fromEntries });
        r.destroy();
        fn.destroy();
        postMessage({ type: "done", id: m.id, result: out.result ?? undefined, images: out.images ?? [], error: out.error ?? undefined });
      }
    } catch (err) {
      postMessage({ type: "status", text: "" });
      postMessage({ type: "done", id: m.id, error: String((err && err.message) || err) });
    }
  });
};
`;

const CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https://cdn.jsdelivr.net blob:; " +
  "connect-src https://cdn.jsdelivr.net; worker-src blob:; img-src data: blob:; style-src 'unsafe-inline'";

/** The iframe's page: starts the worker and passes messages both ways (the worker can't post to the app). */
function frameHtml(): string {
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta charset="utf-8"></head><body><script>
const w = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(WORKER)}], { type: "text/javascript" })));
w.onmessage = (e) => parent.postMessage(e.data, "*");
w.onerror = (e) => parent.postMessage({ type: "fatal", text: e.message || "the Python worker failed to start" }, "*");
addEventListener("message", (e) => { if (e.source === parent) w.postMessage(e.data, e.data.files ? e.data.files.map((f) => f.data) : []); });
parent.postMessage({ type: "ready" }, "*");
</script></body></html>`;
}

type Pending = {
  resolve: (o: Omit<CellOutput, "index" | "hash" | "ranAt">) => void;
  started: number;
  stdout: string;
  stderr: string;
  onOut?: (o: { stdout: string; stderr: string }) => void;
};

export class Kernel {
  private frame: HTMLIFrameElement;
  private ready: Promise<void>;
  private pending = new Map<number, Pending>();
  private next = 1;
  private sentFiles = "";
  /** "Loading Python…", "Loading pandas…", or "" */
  status = "";
  onStatus?: (s: string) => void;

  constructor() {
    this.frame = document.createElement("iframe");
    this.frame.setAttribute("sandbox", "allow-scripts");
    this.frame.setAttribute("aria-hidden", "true");
    this.frame.style.display = "none";
    let ready: () => void;
    this.ready = new Promise((r) => (ready = r));
    addEventListener("message", this.onMessage);
    this.onReady = () => ready();
    this.frame.srcdoc = frameHtml();
    document.body.appendChild(this.frame);
  }

  private onReady: () => void;

  private onMessage = (e: MessageEvent) => {
    if (e.source !== this.frame.contentWindow) return;
    const m = e.data as {
      type: string;
      id?: number;
      text?: string;
      stream?: "stdout" | "stderr";
      result?: CellOutput["result"];
      images?: string[];
      error?: string;
    };
    if (m.type === "ready") return this.onReady();
    if (m.type === "status" || m.type === "fatal") {
      this.status = m.type === "fatal" ? `Python stopped: ${m.text}` : (m.text ?? "");
      this.onStatus?.(this.status);
      if (m.type === "fatal") for (const [id, p] of this.pending) this.pending.delete(id), p.resolve({ error: this.status });
      return;
    }
    const p = m.id !== undefined ? this.pending.get(m.id) : undefined;
    if (!p) return;
    if (m.type === "out") {
      if (m.stream === "stderr") p.stderr += m.text ?? "";
      else p.stdout += m.text ?? "";
      p.onOut?.({ stdout: p.stdout, stderr: p.stderr });
    } else if (m.type === "done") {
      this.pending.delete(m.id!);
      p.resolve({
        ms: Math.round(performance.now() - p.started),
        stdout: p.stdout || undefined,
        stderr: p.stderr || undefined,
        result: m.result ?? undefined,
        images: m.images?.length ? m.images : undefined,
        error: m.error,
      });
    }
  };

  private send(msg: object, transfer: Transferable[] = [], onOut?: Pending["onOut"]) {
    const id = this.next++;
    const done = new Promise<Omit<CellOutput, "index" | "hash" | "ranAt">>((resolve) =>
      this.pending.set(id, { resolve, started: performance.now(), stdout: "", stderr: "", onOut }),
    );
    void this.ready.then(() => this.frame.contentWindow?.postMessage({ ...msg, id }, "*", transfer));
    return done;
  }

  /** Hand files in (at /data/<name>); sent again only when the list changes. */
  async files(list: Array<{ name: string; data: ArrayBuffer }>, key: string): Promise<void> {
    if (!list.length || key === this.sentFiles) return;
    this.sentFiles = key;
    await this.send(
      { type: "files", files: list },
      list.map((f) => f.data),
    );
  }

  run(code: string, onOut?: Pending["onOut"]) {
    return this.send({ type: "run", code }, [], onOut);
  }

  dispose(): void {
    removeEventListener("message", this.onMessage);
    for (const p of this.pending.values()) p.resolve({ error: "Python was restarted" });
    this.pending.clear();
    this.frame.remove();
  }
}

/** One kernel per notebook, for as long as the page is open. */
const kernels = new Map<string, Kernel>();

export function kernelFor(documentId: string): Kernel {
  let k = kernels.get(documentId);
  if (!k) kernels.set(documentId, (k = new Kernel()));
  return k;
}

export function restartKernel(documentId: string): Kernel {
  kernels.get(documentId)?.dispose();
  kernels.delete(documentId);
  return kernelFor(documentId);
}

export function hasKernel(documentId: string): boolean {
  return kernels.has(documentId);
}
