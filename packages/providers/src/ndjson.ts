/** Parse a byte stream of newline-delimited JSON into objects. Tolerates chunks split mid-line. */
export async function* parseNdjson<T = unknown>(
  body: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>,
): AsyncGenerator<T> {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield JSON.parse(line) as T;
    }
  }
  buf += decoder.decode();
  const rest = buf.trim();
  if (rest) yield JSON.parse(rest) as T;
}
