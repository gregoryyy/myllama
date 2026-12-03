// Where an address points (SEC.md, M28): this Mac and the local network are "local", the rest is
// "public". Page fetching refuses local addresses; learned APIs ask before calling one. The check is
// made on the address actually connected to (`publicOnly`), so a name that resolves to a public
// address for the check and to 127.0.0.1 for the connection (DNS rebinding) is refused too.
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent } from "undici";

/** IPv4 as a number, or null. */
function v4(ip: string): number | null {
  const p = ip.split(".");
  if (p.length !== 4 || p.some((x) => !/^\d{1,3}$/.test(x) || Number(x) > 255)) return null;
  return p.reduce((n, x) => n * 256 + Number(x), 0);
}

const inV4 = (n: number, net: string, bits: number) => {
  const base = v4(net)!;
  const size = 2 ** (32 - bits);
  return n >= base && n < base + size;
};

/** The sixteen bytes of an IPv6 address (with an embedded IPv4 tail), or null. */
function v6bytes(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, "");
  const tail = /:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {
    const n = v4(tail[1]!);
    if (n === null) return null;
    s = `${s.slice(0, -tail[1]!.length)}${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const part = (x: string) => (x ? x.split(":") : []);
  const head = part(halves[0]!);
  const rest = halves.length === 2 ? part(halves[1]!) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  const groups = [...head, ...Array<string>(Math.max(fill, 0)).fill("0"), ...rest];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 0xff]);
}

/** True for addresses on this Mac or the local network (and reserved ones): never fetched from the web's say-so. */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const n = v4(ip)!;
    return (
      inV4(n, "0.0.0.0", 8) ||
      inV4(n, "10.0.0.0", 8) ||
      inV4(n, "100.64.0.0", 10) || // CGNAT
      inV4(n, "127.0.0.0", 8) ||
      inV4(n, "169.254.0.0", 16) || // link-local, cloud metadata
      inV4(n, "172.16.0.0", 12) ||
      inV4(n, "192.0.0.0", 24) ||
      inV4(n, "192.168.0.0", 16) ||
      inV4(n, "198.18.0.0", 15) || // benchmarking
      n >= v4("224.0.0.0")! // multicast, reserved, broadcast
    );
  }
  if (v === 6) {
    const b = v6bytes(ip);
    if (!b) return true;
    const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
    const tailV4 = () => b.slice(12).join(".");
    if (zero(0, 15) && (b[15] === 0 || b[15] === 1)) return true; // :: and ::1
    if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return isPrivateAddress(tailV4()); // ::ffff:a.b.c.d
    if (zero(0, 12)) return true; // ::a.b.c.d (deprecated)
    if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return isPrivateAddress(tailV4()); // NAT64
    if (b[0] === 0x20 && b[1] === 0x02) return isPrivateAddress(b.slice(2, 6).join(".")); // 6to4
    if ((b[0]! & 0xfe) === 0xfc) return true; // unique-local
    if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return true; // link-local
    if (b[0] === 0xff) return true; // multicast
    return false;
  }
  return true; // not an address: resolve it first
}

/** Names that are local whatever they resolve to. */
export function isLocalName(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return h === "localhost" || /\.(localhost|local|internal|lan|home\.arpa)$/.test(h) || !h.includes(".");
}

export type Resolve = (host: string) => Promise<string[]>;

export const resolveAll: Resolve = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/** Whether a URL's host is on this Mac or the local network ("local"), by its name or what it resolves to. */
export async function hostKind(raw: string | URL, resolve: Resolve = resolveAll): Promise<"local" | "public"> {
  const url = typeof raw === "string" ? new URL(raw) : raw;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return isPrivateAddress(host) ? "local" : "public";
  if (isLocalName(host)) return "local";
  let addrs: string[];
  try {
    addrs = await resolve(host);
  } catch {
    return "public"; // unknown names fail at the connection, which publicOnly checks again
  }
  return addrs.some(isPrivateAddress) ? "local" : "public";
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** A DNS lookup that fails for local addresses: what the connection really goes to is checked. */
export function publicLookup(hostname: string, options: object, cb: LookupCb): void {
  dnsLookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err, []);
    const list = addrs as LookupAddress[];
    const bad = list.find((a) => isPrivateAddress(a.address));
    if (bad || !list.length) {
      const e: NodeJS.ErrnoException = new Error(`${hostname} is on this Mac or the local network (${bad?.address ?? "no address"})`);
      e.code = "EPRIVATE";
      return cb(e, []);
    }
    if ((options as { all?: boolean }).all) return cb(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  });
}

let agent: Agent | null = null;

/** fetch() options that connect to public addresses only (pass to fetch as `dispatcher`). */
export function publicOnly(): { dispatcher: Agent } {
  agent ??= new Agent({ connect: { lookup: publicLookup as never } });
  return { dispatcher: agent };
}

/** A response body, at most `max` bytes (the rest is dropped). */
export async function readCapped(res: Response, max: number): Promise<{ bytes: Uint8Array; cut: boolean }> {
  if (!res.body) return { bytes: new Uint8Array(), cut: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      chunks.push(value.subarray(0, value.length - (size - max)));
      await reader.cancel();
      return { bytes: new Uint8Array(Buffer.concat(chunks)), cut: true };
    }
    chunks.push(value);
  }
  return { bytes: new Uint8Array(Buffer.concat(chunks)), cut: false };
}
