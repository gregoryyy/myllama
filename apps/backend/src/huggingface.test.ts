import { describe, expect, it } from "vitest";
import { ggufsOf, hfRepo, parseHfRepo, quantOf } from "./huggingface.ts";

// the file list Hugging Face gave for ggml-org/SmolVLM2-2.2B-Instruct-GGUF (sizes in bytes)
const SMOLVLM = [
  { rfilename: ".gitattributes", size: 1878 },
  { rfilename: "README.md", size: 271 },
  { rfilename: "SmolVLM2-2.2B-Instruct-Q4_K_M.gguf", size: 1112602656, lfs: { size: 1112602656 } },
  { rfilename: "SmolVLM2-2.2B-Instruct-Q8_0.gguf", size: 1927933984 },
  { rfilename: "SmolVLM2-2.2B-Instruct-f16.gguf", size: 3627118624 },
  { rfilename: "mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf", size: 592523200 },
  { rfilename: "mmproj-SmolVLM2-2.2B-Instruct-f16.gguf", size: 872303680 },
];

describe("GGUF models from Hugging Face (M25)", () => {
  it("reads a repository from what people paste", () => {
    for (const s of [
      "ggml-org/SmolVLM2-2.2B-Instruct-GGUF",
      "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF",
      "hf.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF",
      "huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF/tree/main",
    ])
      expect(parseHfRepo(s)).toEqual({ repo: "ggml-org/SmolVLM2-2.2B-Instruct-GGUF", quant: null });
    expect(parseHfRepo(" hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M ")).toEqual({ repo: "bartowski/Qwen3-8B-GGUF", quant: "Q4_K_M" });
    expect(parseHfRepo("just-a-name")).toBeNull();
    expect(parseHfRepo("https://huggingface.co/models?search=gguf")).toBeNull();
  });

  it("finds the quantization in GGUF file names", () => {
    expect(quantOf("SmolVLM2-2.2B-Instruct-Q4_K_M.gguf")).toBe("Q4_K_M");
    expect(quantOf("model.IQ4_XS-00001-of-00002.gguf")).toBe("IQ4_XS");
    expect(quantOf("Qwen3-30B-A3B-UD-Q4_K_XL.gguf")).toBe("UD-Q4_K_XL");
    expect(quantOf("model-f16.gguf")).toBe("F16");
    expect(quantOf("model-BF16.gguf")).toBe("BF16");
    expect(quantOf("subdir/model-Q8_0.gguf")).toBe("Q8_0");
    expect(quantOf("model.gguf")).toBeNull();
  });

  it("lists quantizations by size, counts split files once, and finds the vision projector", () => {
    const r = ggufsOf("ggml-org/SmolVLM2-2.2B-Instruct-GGUF", SMOLVLM);
    expect(r.quants.map((q) => [q.tag, q.size, q.pull])).toEqual([
      ["Q4_K_M", 1112602656, "hf.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF:Q4_K_M"],
      ["Q8_0", 1927933984, "hf.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF:Q8_0"],
      ["F16", 3627118624, "hf.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF:F16"],
    ]);
    expect(r.projector).toEqual({ file: "mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf", size: 592523200 });
    const split = ggufsOf("a/b", [
      { rfilename: "m-Q8_0-00001-of-00002.gguf", size: 10 },
      { rfilename: "m-Q8_0-00002-of-00002.gguf", size: 5 },
    ]);
    expect(split).toEqual({ quants: [{ tag: "Q8_0", size: 15, files: 2, pull: "hf.co/a/b:Q8_0" }], projector: null });
  });

  it("looks a repository up, and says why one can't be pulled", async () => {
    const asked: string[] = [];
    const fake = (status: number, body: unknown) =>
      (async (url: string | URL | Request) => {
        asked.push(String(url));
        return new Response(JSON.stringify(body), { status });
      }) as typeof fetch;
    const r = await hfRepo(
      "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF",
      fake(200, { id: "ggml-org/SmolVLM2-2.2B-Instruct-GGUF", gated: false, siblings: SMOLVLM }),
    );
    expect(asked[0]).toBe("https://huggingface.co/api/models/ggml-org/SmolVLM2-2.2B-Instruct-GGUF?blobs=true");
    expect(r).toMatchObject({ repo: "ggml-org/SmolVLM2-2.2B-Instruct-GGUF", url: "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF", gated: false });
    expect(r.quants).toHaveLength(3);
    await expect(hfRepo("nobody/nothing", fake(401, { error: "x" }))).rejects.toThrow(/isn't on Hugging Face, or it's private/);
    await expect(hfRepo("a/safetensors-only", fake(200, { id: "a/safetensors-only", siblings: [{ rfilename: "model.safetensors" }] }))).rejects.toThrow(
      /has no GGUF files/,
    );
    await expect(hfRepo("not a repo", fake(200, {}))).rejects.toThrow(/Give a Hugging Face repository/);
    expect((await hfRepo("g/m", fake(200, { id: "g/m", gated: "manual", siblings: [{ rfilename: "m-Q4_0.gguf", size: 1 }] }))).gated).toBe("manual");
  });
});
