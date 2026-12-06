// Signing this browser in with the launch token (M26): opening myllama from its link
// (http://localhost:…/?token=…) sets a cookie; after that the browser stays signed in for a year. The
// server opens the link itself when it starts, and the Sign in button has it open the link again.
import { btnPrimary } from "@myllama/ui/ui";
import { useEffect, useState } from "react";

/** Sign in with a token in the address, if there is one (and take it out of the address). */
export async function signIn(): Promise<"signed-in" | "needed"> {
  const url = new URL(location.href);
  const token = url.searchParams.get("token");
  if (token) {
    url.searchParams.delete("token");
    history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    const r = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) }).catch(
      () => null,
    );
    if (r?.status === 401) return "needed";
  }
  const r = await fetch("/api/session").catch(() => null);
  // a server that can't be reached shows its own error in the app
  return r?.status === 401 ? "needed" : "signed-in";
}

/** The page's own port, so the server opens the link where this page is served. */
const pagePort = () => Number(location.port) || (location.protocol === "https:" ? 443 : 80);

/**
 * Shown instead of the app when this browser isn't signed in. Sign in has the server open the sign-in
 * link in the default browser; this page reloads as soon as that signed this browser in.
 */
export function SignInNeeded() {
  const [state, setState] = useState<"idle" | "opened" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (state !== "opened") return;
    const poll = setInterval(() => {
      void fetch("/api/session")
        .then((r) => r.ok && location.reload())
        .catch(() => {});
    }, 1500);
    return () => clearInterval(poll);
  }, [state]);
  const open = async () => {
    setError(null);
    const r = await fetch("/api/session/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ port: pagePort() }),
    }).catch(() => null);
    if (r?.ok) return setState("opened");
    const body = (await r?.json().catch(() => null)) as { error?: string } | null;
    setError(body?.error ?? "myllama's server doesn't answer: is it running?");
    setState("failed");
  };
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-md space-y-4 text-sm text-neutral-700 dark:text-neutral-300">
        <h1 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100">Sign in to myllama</h1>
        {state === "opened" ? (
          <p>myllama opened in a new tab of your default browser, signed in. This tab follows in a moment if it's the same browser.</p>
        ) : (
          <>
            <p>This browser isn't signed in yet. Signing in keeps other programs on this computer away from your chats and tools.</p>
            <button type="button" className={btnPrimary} onClick={() => void open()}>
              Sign in
            </button>
          </>
        )}
        {error && <p className="text-red-600">{error}</p>}
        <p className="text-xs text-neutral-500">
          Using a browser that isn't your default one? Open the link the server printed when it started, or run{" "}
          <code className="rounded bg-neutral-100 px-1 dark:bg-neutral-800">just open</code> in the myllama folder and copy the link it prints.
        </p>
      </div>
    </div>
  );
}
