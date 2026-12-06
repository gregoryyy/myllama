// Settings → Local models → From Hugging Face (ROAD.md §3 M25): paste a repository, see its GGUF
// quantizations with their sizes and whether a vision projector comes along, and pull one through Ollama
// as hf.co/<repo>:<quant>.
import type { HfGgufRepo } from "@myllama/core";
import { useState } from "react";
import { api } from "../../api.ts";
import { formatBytes } from "../../util.ts";
import { input } from "../ui/ui.tsx";

const btn =
  "rounded-md border border-neutral-200 px-2 py-0.5 text-xs hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800";

export function HuggingFacePull({ onPull, busy }: { onPull: (name: string) => void; busy: boolean }) {
  const [repo, setRepo] = useState("");
  const [found, setFound] = useState<HfGgufRepo | null>(null);
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const look = async () => {
    setLooking(true);
    setError(null);
    setFound(null);
    try {
      setFound(await api.ollamaHf(repo.trim()));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLooking(false);
    }
  };
  return (
    <div className="mt-4">
      <h3 className="mb-1 text-sm font-medium">From Hugging Face</h3>
      <p className="mb-2 text-xs text-neutral-500">
        A repository with GGUF files, e.g. <code>ggml-org/gemma-3-4b-it-GGUF</code> or its huggingface.co address. Ollama downloads the quantization you pick
        and, for a model that sees images, its vision projector.
      </p>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (repo.trim()) void look();
        }}
      >
        <input
          value={repo}
          onChange={(e) => setRepo(e.target.value)}
          placeholder="user/repo"
          className={`${input} w-72`}
          aria-label="Hugging Face repository"
        />
        <button type="submit" disabled={!repo.trim() || looking} className={btn}>
          {looking ? "Looking…" : "Look up"}
        </button>
        <a
          href={`https://huggingface.co/models?library=gguf&sort=trending${repo.trim() ? `&search=${encodeURIComponent(repo.trim().replace(/^(https?:\/\/)?(www\.)?(huggingface\.co|hf\.co)\//, ""))}` : ""}`}
          target="_blank"
          rel="noopener noreferrer"
          className="self-center text-sm text-neutral-500 underline decoration-neutral-300 underline-offset-2 hover:text-neutral-800 dark:decoration-neutral-600 dark:hover:text-neutral-200"
          title="Find GGUF models on huggingface.co (searches for what you typed)"
        >
          Search Hugging Face ↗
        </a>
      </form>
      {error && <p className="mt-1.5 text-xs text-red-600">{error}</p>}
      {found && (
        <div className="mt-2 rounded-lg border border-neutral-200 p-2 text-sm dark:border-neutral-800">
          <div className="mb-1 flex flex-wrap items-baseline gap-2">
            <a href={found.url} target="_blank" rel="noopener noreferrer" className="font-medium underline">
              {found.repo}
            </a>
            {found.projector && (
              <span
                className="rounded bg-teal-50 px-1.5 text-xs text-teal-700 dark:bg-teal-950/40 dark:text-teal-300"
                title={`${found.projector.file} · ${formatBytes(found.projector.size)}`}
              >
                sees images (+{formatBytes(found.projector.size)} projector)
              </span>
            )}
            {found.gated && (
              <span className="text-xs text-amber-700 dark:text-amber-400">accept its terms on Hugging Face first; Ollama may still be refused</span>
            )}
          </div>
          <table className="w-full text-xs">
            <tbody>
              {found.quants.map((q) => (
                <tr key={q.tag} className="border-t border-neutral-100 dark:border-neutral-800">
                  <td className="py-1 pr-3 font-mono">{q.tag}</td>
                  <td className="py-1 pr-3 text-neutral-500">
                    {formatBytes(q.size)}
                    {q.files > 1 ? ` in ${q.files} files` : ""}
                  </td>
                  <td className="py-1 text-right">
                    <button type="button" className={btn} disabled={busy} onClick={() => onPull(q.pull)} title={`ollama pull ${q.pull}`}>
                      Pull
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
