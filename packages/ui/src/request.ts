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

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(body?.error ?? `HTTP ${res.status}`, res.status, body);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

