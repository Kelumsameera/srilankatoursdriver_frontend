import "server-only";
import { isIP } from "node:net";
import { resolve4, resolve6 } from "node:dns/promises";
import type { LookupFunction } from "node:net";

/**
 * Centralized SSRF prevention for user-supplied IMAP/SMTP/discovery destinations.
 *
 * Mail servers must be reached only over verified TLS on public hosts with validated
 * ports. DNS rebinding is mitigated by validating every resolved address while keeping
 * TLS hostname verification enabled for the original hostname.
 */

/** IMAP: implicit TLS on 993 only. SMTP: implicit TLS on 465 or mandatory STARTTLS on 587. */
export type ImapTlsMode = "tls";
export type SmtpTlsMode = "tls" | "starttls";
export type MailTlsMode = SmtpTlsMode;

export interface MailServerEndpoint {
  host: string;
  port: number;
  tlsMode: MailTlsMode;
}

/** Blocked hostnames independent of DNS resolution. */
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "broadcasthost",
  "metadata.google.internal",
  "metadata",
  "instance-data",
  "kubernetes.default.svc",
]);

const BLOCKED_SUFFIXES = [".local", ".localhost", ".internal", ".lan", ".home", ".corp", ".intranet", ".localdomain"];

/** Secure incoming/submission ports. Custom servers may use additional explicitly allowed secure ports. */
export const DEFAULT_IMAP_TLS_PORTS = [993];
export const DEFAULT_SMTP_TLS_PORTS = [465];
export const DEFAULT_SMTP_STARTTLS_PORTS = [587];

function ipv4Octets(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((p) => Number(p));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return octets;
}

export function isPrivateOrReservedIPv4(ip: string): boolean {
  const o = ipv4Octets(ip);
  if (!o) return true;
  const [a, b] = o;
  if (a === 0) return true; // "this" network
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local incl. cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 192 && b === 0 && o[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && o[2] === 2) return true; // TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && o[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && o[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  if (a === 192 && b === 88 && o[2] === 99) return true;
  if (ip === "255.255.255.255") return true;
  return false;
}

function ipv6ToBytes(ip: string): number[] | null {
  let value = ip.trim();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  const zoneIndex = value.indexOf("%");
  if (zoneIndex !== -1) value = value.slice(0, zoneIndex); // drop scope id; still validated
  // IPv4-mapped IPv6: ::ffff:a.b.c.d
  const mapped = /::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(value);
  if (mapped) {
    const v4 = ipv4Octets(mapped[1]);
    if (!v4) return null;
    const bytes = new Array(16).fill(0);
    bytes[10] = 0xff;
    bytes[11] = 0xff;
    bytes[12] = v4[0];
    bytes[13] = v4[1];
    bytes[14] = v4[2];
    bytes[15] = v4[3];
    return bytes;
  }
  const doubleColon = value.split("::");
  if (doubleColon.length > 2) return null;
  const head = doubleColon[0] ? doubleColon[0].split(":") : [];
  const tail = doubleColon.length === 2 && doubleColon[1] ? doubleColon[1].split(":") : [];
  const bytes: number[] = [];
  const pushGroup = (g: string) => {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return false;
    const n = parseInt(g, 16);
    bytes.push((n >> 8) & 0xff, n & 0xff);
    return true;
  };
  for (const g of head) if (!pushGroup(g)) return null;
  const missing = 16 - (head.length + tail.length) * 2;
  if (doubleColon.length === 2) {
    if (missing < 0) return null;
    for (let i = 0; i < missing; i++) bytes.push(0);
  } else if (bytes.length !== 16) {
    return null;
  }
  for (const g of tail) if (!pushGroup(g)) return null;
  if (bytes.length !== 16) return null;
  return bytes;
}

export function isPrivateOrReservedIPv6(ip: string): boolean {
  const b = ipv6ToBytes(ip);
  if (!b) return true;
  // ::1 loopback, :: unspecified
  if (b.every((x) => x === 0)) return true;
  if (b.slice(0, 15).every((x) => x === 0) && b[15] === 1) return true;
  // IPv4-mapped IPv6 ::ffff:a.b.c.d -> validate embedded IPv4
  if (b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff) {
    return isPrivateOrReservedIPv4(`${b[12]}.${b[13]}.${b[14]}.${b[15]}`);
  }
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if ((b[0] & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (b[0] === 0xff) return true; // ff00::/8 multicast
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true; // 2001:db8::/32 doc
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true; // 2001::/32 Teredo
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x02) return true; // benchmarking
  return false;
}

/** Reject IPs that are not safe public unicast destinations. */
export function isUnsafeIpAddress(ip: string): boolean {
  const version = isIP(ip.replace(/^\[/, "").replace(/\]$/, ""));
  if (version === 4) return isPrivateOrReservedIPv4(ip);
  if (version === 6) return isPrivateOrReservedIPv6(ip);
  return true; // not a literal IP -> caller resolves DNS separately; unknown is unsafe
}

export function assertSafeMailHost(host: string): void {
  const trimmed = host.trim();
  if (!trimmed) throw new Error("Mail host is required");
  const lower = trimmed.toLowerCase().replace(/\.$/, "");
  if (lower.includes("\0")) throw new Error("Invalid mail host");
  // Reject embedded schemes/paths/credentials.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || trimmed.includes("/") || trimmed.includes("@")) {
    throw new Error("Mail host must be a bare hostname or IP address");
  }
  if (BLOCKED_HOSTNAMES.has(lower)) throw new Error("Mail host is not permitted");
  if (BLOCKED_SUFFIXES.some((suffix) => lower.endsWith(suffix))) throw new Error("Mail host is not permitted");
  if (lower === "0.0.0.0" || lower === "::" || lower === "[::]") throw new Error("Mail host is not permitted");
  const literal = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  if (isIP(literal) && isUnsafeIpAddress(literal)) throw new Error("Mail host IP address is not permitted");
}

export function assertAllowedPort(port: number, allowedPorts: number[], label: string): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${label} port is invalid`);
  if (!allowedPorts.includes(port)) throw new Error(`${label} port ${port} is not permitted`);
}

export function assertSecureTlsMode(mode: string, kind: "imap" | "smtp"): MailTlsMode {
  if (kind === "imap") {
    if (mode === "tls") return "tls";
    // IMAP STARTTLS (port 143) is intentionally unsupported: implicit TLS on 993 only.
    throw new Error("IMAP requires implicit TLS on port 993; STARTTLS and plaintext are not permitted");
  }
  if (mode === "tls") return "tls";
  if (mode === "starttls") return "starttls";
  // No insecure plaintext authentication; no disabling certificate validation.
  throw new Error("SMTP requires implicit TLS (465) or STARTTLS (587); plaintext is not permitted");
}

/** Enforce the only permitted port/TLS pairings. */
export function assertTlsPortPairing(kind: "imap" | "smtp", port: number, tlsMode: MailTlsMode): void {
  if (kind === "imap") {
    if (port !== 993 || tlsMode !== "tls") throw new Error("IMAP must use port 993 with implicit TLS");
    return;
  }
  if (port === 465 && tlsMode === "tls") return;
  if (port === 587 && tlsMode === "starttls") return;
  throw new Error("SMTP must use port 465 with implicit TLS or port 587 with STARTTLS");
}

/** Validate a complete user-supplied incoming/outgoing server configuration. */
export function validateMailServerEndpoint(endpoint: { host: string; port: number; tlsMode: string; kind: "imap" | "smtp"; allowedPorts?: number[] }): MailServerEndpoint {
  assertSafeMailHost(endpoint.host);
  const tlsMode = assertSecureTlsMode(endpoint.tlsMode, endpoint.kind);
  const defaultPorts =
    endpoint.kind === "imap"
      ? [...DEFAULT_IMAP_TLS_PORTS]
      : tlsMode === "starttls"
        ? [...DEFAULT_SMTP_STARTTLS_PORTS]
        : [...DEFAULT_SMTP_TLS_PORTS];
  const allowed = (endpoint.allowedPorts ?? defaultPorts).filter((port) => defaultPorts.includes(port));
  assertAllowedPort(endpoint.port, allowed, endpoint.kind.toUpperCase());
  assertTlsPortPairing(endpoint.kind, endpoint.port, tlsMode);
  return { host: endpoint.host.trim(), port: endpoint.port, tlsMode };
}

/** Resolve DNS and validate every returned address (DNS-rebinding mitigation). Keep TLS hostname verification for `host`. */
export async function resolveSafeAddresses(host: string): Promise<string[]> {
  assertSafeMailHost(host);
  const literal = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIP(literal)) {
    if (isUnsafeIpAddress(literal)) throw new Error("Mail host IP address is not permitted");
    return [literal];
  }
  const addresses = await resolveAll(host);
  if (!addresses.length) throw new Error("Mail host DNS did not resolve to any address");
  for (const address of addresses) {
    if (isUnsafeIpAddress(address)) throw new Error("Mail host resolved to a non-permitted address");
  }
  return addresses;
}


export interface PinnedMailDestination {
  /** Validated public IP literal the socket connects to (no further DNS lookups happen). */
  address: string;
  family: 4 | 6;
  /** Original hostname, used for SNI + certificate hostname verification. */
  servername: string;
}

type Resolver = (host: string) => Promise<string[]>;
let resolver4: Resolver = resolve4;
let resolver6: Resolver = resolve6;

/** Test seam: swap DNS resolvers with controlled fakes. */
export function setMailDnsResolversForTesting(v4: Resolver | null, v6: Resolver | null): void {
  resolver4 = v4 ?? resolve4;
  resolver6 = v6 ?? resolve6;
}

async function resolveAll(host: string): Promise<string[]> {
  const [v4, v6] = await Promise.all([resolver4(host).catch(() => [] as string[]), resolver6(host).catch(() => [] as string[])]);
  return [...v4, ...v6];
}

/**
 * Resolve once, validate EVERY address (any private answer fails closed: mixed answers are a
 * DNS-rebinding signal), and pin the socket to one validated IP. Transports receive the IP literal
 * as `host` (ImapFlow and Nodemailer skip DNS for IP literals) and the hostname as `servername`, so
 * TLS still verifies the certificate against the original hostname.
 */
export async function pinMailDestination(host: string): Promise<PinnedMailDestination> {
  assertSafeMailHost(host);
  const trimmed = host.trim();
  const literal = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  if (isIP(literal)) {
    if (isUnsafeIpAddress(literal)) throw new Error("Mail host IP address is not permitted");
    return { address: literal, family: isIP(literal) === 6 ? 6 : 4, servername: literal };
  }
  const addresses = await resolveAll(trimmed);
  if (!addresses.length) throw new Error("Mail host DNS did not resolve to any address");
  if (addresses.some((address) => isUnsafeIpAddress(address))) throw new Error("Mail host resolved to a non-permitted address");
  const address = addresses[0]!;
  return { address, family: isIP(address) === 6 ? 6 : 4, servername: trimmed.replace(/\.$/, "") };
}

/**
 * Defense-in-depth Node `lookup` hook (used only if a transport ever resolves a hostname itself).
 * Supports `{ all: true }` (Node autoSelectFamily) and fails closed on any unsafe answer.
 */
export const safeMailLookup: LookupFunction = (hostname, options, callback) => {
  resolveAll(hostname)
    .then((all) => {
      if (!all.length) return callback(new Error("Mail host DNS did not resolve"), "", 0);
      if (all.some((a) => isUnsafeIpAddress(a))) return callback(new Error("Mail host resolved to a non-permitted address"), "", 0);
      if (options && (options as { all?: boolean }).all) {
        const list = all.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }));
        return (callback as unknown as (err: Error | null, addresses: { address: string; family: number }[]) => void)(null, list);
      }
      const address = all[0]!;
      callback(null, address, isIP(address) === 6 ? 6 : 4);
    })
    .catch((error) => callback(error instanceof Error ? error : new Error("DNS resolution failed"), "", 0));
};
