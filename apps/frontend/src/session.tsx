// Signing this browser in with the launch token (M26): opening myllama from its link
// (http://localhost:…/?token=…) sets a cookie; after that the browser stays signed in for a year.

/** Sign in with a token in the address, if there is one (and take it out of the address). */
export async function signIn(): Promise<"signed-in" | "needed"> {
  const url = new URL(location.href);
  const token = url.searchParams.get("token");
  if (token) {
    url.searchParams.delete("token");
    history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    const r = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) }).catch(() => null);
    if (r?.status === 401) return "needed";
  }
  const r = await fetch("/api/session").catch(() => null);
  // a server that can't be reached shows its own error in the app
  return r?.status === 401 ? "needed" : "signed-in";
}

/** Shown instead of the app when this browser isn't signed in. */
export function SignInNeeded() {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-md space-y-3 text-sm text-neutral-700 dark:text-neutral-300">
        <h1 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100">Open myllama from its link</h1>
        <p>
          myllama answers only browsers that opened it from its link, so other programs on this computer can't use it. In a terminal in the myllama folder, run{" "}
          <code className="rounded bg-neutral-100 px-1 dark:bg-neutral-800">just open</code>, or use the link the server printed when it started.
        </p>
        <p className="text-neutral-500">The link is needed once per browser, and again after the token was renewed in Settings → Services.</p>
      </div>
    </div>
  );
}
