import "server-only";
import { resolveMx } from "node:dns/promises";
import { EMAIL_PROVIDER_REGISTRY, type EmailProviderDescriptor } from "./provider-registry";
import type { ProviderServerDefaults } from "./provider-registry";

export interface ProviderDetectionResult {
  /** Best guess; always falls back to custom IMAP/SMTP. */
  providerId: string;
  descriptor?: EmailProviderDescriptor;
  /** Likely provider label for display. */
  label: string;
  /** Suggested safe server settings (never derived from MX alone for IMAP/SMTP endpoints). */
  suggestedServer: ProviderServerDefaults;
  /** Appropriate auth methods. */
  authMethods: EmailProviderDescriptor["authMethods"];
  /** MX hostnames seen (identification hints only). */
  mxHints: string[];
  /** Whether automatic detection was certain. */
  confident: boolean;
  /** Manual fallback is always available. */
  manualFallback: true;
}

const FALLBACK: ProviderDetectionResult = {
  providerId: "custom-imap-smtp",
  label: "Custom IMAP/SMTP",
  suggestedServer: {},
  authMethods: ["password", "app-password"],
  mxHints: [],
  confident: false,
  manualFallback: true,
};

function domainOf(emailAddress: string): string {
  const at = emailAddress.lastIndexOf("@");
  if (at < 0) return "";
  return emailAddress.slice(at + 1).trim().toLowerCase().replace(/\.$/, "");
}

function matchDomain(domain: string): EmailProviderDescriptor | undefined {
  return EMAIL_PROVIDER_REGISTRY.find((d) => d.domains.includes(domain));
}

/** Safe known-domain + MX-hint detection. Never sends credentials; never uses MX to pick IMAP/SMTP endpoints. */
export async function detectProvider(emailAddress: string): Promise<ProviderDetectionResult> {
  const domain = domainOf(emailAddress);
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) return { ...FALLBACK };

  const known = matchDomain(domain);
  if (known) {
    return { providerId: known.id, descriptor: known, label: known.label, suggestedServer: known.serverDefaults, authMethods: known.authMethods, mxHints: [], confident: true, manualFallback: true };
  }

  // MX is only a hint for identifying provider; endpoints still come from trusted registry or manual config.
  let mx: string[] = [];
  try {
    const records = await resolveMx(domain);
    mx = records.map((r) => r.exchange.toLowerCase().replace(/\.$/, ""));
  } catch {
    mx = [];
  }

  for (const descriptor of EMAIL_PROVIDER_REGISTRY) {
    if (descriptor.mxHints.some((hint) => mx.some((m) => m.includes(hint)))) {
      return { providerId: descriptor.id, descriptor, label: descriptor.label, suggestedServer: descriptor.serverDefaults, authMethods: descriptor.authMethods, mxHints: mx, confident: true, manualFallback: true };
    }
  }

  // cPanel/Roundcube-style private servers: suggest conventional secure hosts but require manual confirmation.
  return {
    ...FALLBACK,
    mxHints: mx,
    suggestedServer: {
      imapHost: `imap.${domain}`,
      imapPort: 993,
      imapTls: "tls",
      smtpHost: `mail.${domain}`,
      smtpPort: 465,
      smtpTls: "tls",
      usernameHint: "full email address",
    },
  };
}
