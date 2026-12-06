// Calling myllama's API from the browser: JSON in and out, errors with the server's message.

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** the error response body (e.g. the current file on a 409 conflict) */
    readonly body?: unknown,
  ) {
    super(message);
  }
}

/**
 * `fetch` for myllama's API when the answer isn't plain JSON (a stream, text, an upload's result):
 * on a 401 for the launch token (rotated in another browser, M26) the app shows how to sign in.
 */
export async function fetchApi(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.status === 401) {
    const body = (await res
      .clone()
      .json()
      .catch(() => null)) as { code?: string } | null;
    if (body?.code === "launch_token") window.dispatchEvent(new Event("myllama:signed-out"));
  }
  return res;
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetchApi(url, init);
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw new ApiError(body?.error ?? `HTTP ${res.status}`, res.status, body);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
