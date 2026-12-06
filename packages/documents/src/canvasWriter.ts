// Turns one answer's <document>/<edit> blocks into canvas documents and versions while it streams
// (DESIGN.md §12.2). Chat text passes through; documents stream to the canvas and are saved as
// versions tied to the answer's node, so they follow the conversation tree.
import { nodeText, type ContentPart, type DocumentRef, type ServerChatEvent } from "@myllama/core";
import { DocStreamParser, type DocStreamEvent } from "./docstream.ts";
import { applyEdits, normalizeDocType, type Documents } from "./documents.ts";

interface Streaming {
  documentId: string;
  versionId: string;
  content: string;
  ref: Omit<DocumentRef, "version"> & { version: number };
  lastSave: number;
}

export interface CanvasWriterDeps {
  documents: Documents;
  conversationId: string;
  nodeId: string;
  modelRef: string;
  /** nodes on this answer's path (to find the version an edit applies to) */
  pathIds: Set<string>;
  send: (e: ServerChatEvent) => Promise<void>;
  /** a document was created or got a new version (live sync to other windows, project files) */
  onChange?: (documentId: string, versionId: string, content: string) => void;
  /** a new document: e.g. add it to the chat's open documents */
  onCreate?: (documentId: string) => void;
  /** canvas.auto: ask (M33): new documents are offered in the answer, not created */
  offer?: boolean;
}

export class CanvasWriter {
  private parser = new DocStreamParser();
  private cur: Streaming | null = null;
  /** a document being offered (ask mode) */
  private offering: Extract<ContentPart, { type: "document_offer" }> | null = null;
  /** ordered answer parts: text and document references */
  readonly parts: ContentPart[] = [];

  constructor(private readonly d: CanvasWriterDeps) {}

  /** Feed a text delta; returns the part of it that is chat text. */
  async feed(text: string): Promise<string> {
    return this.handle(this.parser.feed(text));
  }

  /** End of the answer (or stop): flush and close anything still open. */
  async finish(): Promise<string> {
    const out = await this.handle(this.parser.end());
    // no stray blank lines where a document was cut out
    const texts = this.parts.filter((p): p is Extract<ContentPart, { type: "text" }> => p.type === "text");
    if (texts[0]) texts[0].text = texts[0].text.replace(/^\s+/, "");
    if (texts.at(-1)) texts.at(-1)!.text = texts.at(-1)!.text.replace(/\s+$/, "");
    for (const t of texts) t.text = t.text.replace(/\n{3,}/g, "\n\n");
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i]!;
      if (p.type === "text" && !p.text) this.parts.splice(i, 1);
    }
    return out;
  }

  /** The chat text of the answer so far. */
  text(): string {
    return nodeText({ content: this.parts }).replace(/\n{3,}/g, "\n\n");
  }

  private addText(t: string): void {
    if (!t) return;
    const last = this.parts.at(-1);
    if (last?.type === "text") last.text += t;
    else this.parts.push({ type: "text", text: t });
  }

  private async handle(events: DocStreamEvent[]): Promise<string> {
    let out = "";
    for (const e of events) {
      if (e.type === "text") {
        this.addText(e.text);
        out += e.text;
      } else if (e.type === "doc_open") await this.open(e.attrs);
      else if (e.type === "doc_delta") await this.delta(e.text);
      else if (e.type === "doc_close") await this.close();
      else {
        const note = await this.edit(e.attrs, e.edits);
        if (note) {
          this.addText(note);
          out += note;
        }
      }
    }
    return out;
  }

  /** Find a document of this chat by id, or by title when the model mangled the id. */
  private find(idOrTitle: string | undefined, title?: string) {
    const { documents, conversationId } = this.d;
    if (idOrTitle) {
      const byId = documents.get(idOrTitle);
      if (byId) return byId;
    }
    const want = (title ?? idOrTitle ?? "").trim().toLowerCase();
    return want ? documents.list(conversationId).find((x) => x.title.toLowerCase() === want || x.id.startsWith(want)) : undefined;
  }

  private async open(attrs: Record<string, string>): Promise<void> {
    const { documents, nodeId, modelRef, conversationId } = this.d;
    const existing = attrs.id ? this.find(attrs.id, attrs.title) : undefined;
    if (!existing && this.d.offer) {
      // ask mode: the document goes into the answer, to open in the canvas or not
      const docType = normalizeDocType(attrs.type);
      this.offering = {
        type: "document_offer",
        title: attrs.title || "Untitled",
        docType,
        ...(attrs.language ? { language: attrs.language } : {}),
        content: "",
      };
      this.parts.push(this.offering);
      await this.d.send({ type: "offer", status: "streaming", title: this.offering.title, docType });
      return;
    }
    if (existing) {
      // full rewrite of an open document
      const base = documents.resolve(existing.id, this.d.pathIds)!;
      const stale = attrs.base && Number(attrs.base) !== base.version.number && base.version.author === "user";
      const meta = documents.addVersion(existing.id, {
        content: "",
        author: "model",
        nodeId,
        modelRef,
        parentVersionId: base.version.id,
        note: stale ? `based on v${attrs.base}; replaced v${base.version.number}` : null,
      });
      if (attrs.title && attrs.title !== existing.title) documents.update(existing.id, { title: attrs.title });
      this.cur = {
        documentId: existing.id,
        versionId: meta.id,
        content: "",
        lastSave: Date.now(),
        ref: {
          documentId: existing.id,
          versionId: meta.id,
          version: meta.number,
          title: attrs.title || existing.title,
          docType: existing.type,
          action: "rewritten",
          note: stale ? `Rewrote it from v${attrs.base}; your edits in v${base.version.number} are kept as that version` : undefined,
        },
      };
      await this.d.send({ type: "document", status: "streaming", document: documents.get(existing.id)!, version: meta, content: "" });
      return;
    }
    const type = normalizeDocType(attrs.type);
    const view = documents.create({
      title: attrs.title || "Untitled",
      type,
      language: attrs.language || (type === "code" && attrs.type && attrs.type !== "code" ? attrs.type : undefined),
      content: "",
      conversationId,
      author: "model",
      nodeId,
      modelRef,
    });
    this.cur = {
      documentId: view.document.id,
      versionId: view.version.id,
      content: "",
      lastSave: Date.now(),
      ref: { documentId: view.document.id, versionId: view.version.id, version: 1, title: view.document.title, docType: type, action: "created" },
    };
    this.d.onCreate?.(view.document.id);
    await this.d.send({ type: "document", status: "streaming", document: view.document, version: view.version, content: "" });
  }

  private async delta(text: string): Promise<void> {
    if (this.offering) {
      this.offering.content += text;
      await this.d.send({ type: "offer_delta", text });
      return;
    }
    const c = this.cur;
    if (!c) return;
    c.content += text;
    await this.d.send({ type: "document_delta", documentId: c.documentId, text });
    // save now and then, so a crash keeps most of it
    if (Date.now() - c.lastSave > 2000) {
      this.d.documents.setContent(c.versionId, c.content);
      c.lastSave = Date.now();
    }
  }

  private async close(): Promise<void> {
    if (this.offering) {
      const o = this.offering;
      this.offering = null;
      await this.d.send({ type: "offer", status: "done", title: o.title, docType: o.docType, content: o.content });
      return;
    }
    const c = this.cur;
    if (!c) return;
    this.cur = null;
    const { documents } = this.d;
    documents.setContent(c.versionId, c.content);
    this.parts.push({ type: "document", ref: c.ref });
    this.d.onChange?.(c.documentId, c.versionId, c.content);
    await this.d.send({
      type: "document",
      status: "done",
      document: documents.get(c.documentId)!,
      version: documents.versionMeta(c.versionId)!,
      ref: c.ref,
      content: c.content,
    });
  }

  /** Apply an <edit>; returns a chat note when it couldn't be applied at all. */
  private async edit(attrs: Record<string, string>, edits: Array<{ find: string; replace: string }>): Promise<string> {
    const { documents, nodeId, modelRef } = this.d;
    const doc = this.find(attrs.document ?? attrs.id, attrs.title);
    if (!doc) return `\n\n_(Couldn't apply an edit: there is no open document "${attrs.document ?? attrs.id ?? "?"}".)_\n\n`;
    const base = documents.resolve(doc.id, this.d.pathIds)!;
    const r = applyEdits(base.content, edits);
    if (!r.applied) {
      return `\n\n_(Couldn't apply the edit to "${doc.title}": ${r.failed.map((f) => f.reason).join(", ") || "no changes"}.)_\n\n`;
    }
    // several edit blocks for one document in one answer make one version
    const earlier = this.parts.find(
      (p): p is Extract<ContentPart, { type: "document" }> => p.type === "document" && p.ref.documentId === doc.id && p.ref.versionId === base.version.id,
    );
    if (earlier && earlier.ref.action === "edited") {
      documents.setContent(base.version.id, r.text);
      earlier.ref.changes = (earlier.ref.changes ?? 0) + r.applied;
      if (r.failed.length) earlier.ref.failed = (earlier.ref.failed ?? 0) + r.failed.length;
      this.d.onChange?.(doc.id, base.version.id, r.text);
      await this.d.send({
        type: "document",
        status: "done",
        document: documents.get(doc.id)!,
        version: documents.versionMeta(base.version.id)!,
        ref: earlier.ref,
        content: r.text,
      });
      return "";
    }
    const baseNote = attrs.base && Number(attrs.base) !== base.version.number ? `written for v${attrs.base}, applied to v${base.version.number}` : null;
    const meta = documents.addVersion(doc.id, {
      content: r.text,
      author: "model",
      nodeId,
      modelRef,
      parentVersionId: base.version.id,
      note: [baseNote, r.failed.length ? `${r.failed.length} change(s) not applied` : null].filter(Boolean).join("; ") || null,
    });
    const ref: DocumentRef = {
      documentId: doc.id,
      versionId: meta.id,
      version: meta.number,
      title: doc.title,
      docType: doc.type,
      action: "edited",
      changes: r.applied,
      failed: r.failed.length || undefined,
      note: baseNote ? `Edits written for v${attrs.base} were applied to v${base.version.number}` : undefined,
    };
    this.parts.push({ type: "document", ref });
    this.d.onChange?.(doc.id, meta.id, r.text);
    await this.d.send({ type: "document", status: "done", document: documents.get(doc.id)!, version: meta, ref, content: r.text });
    return "";
  }
}
