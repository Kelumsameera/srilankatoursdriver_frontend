import test from "node:test";
import assert from "node:assert/strict";
import { EMAIL_PROVIDER_REGISTRY, supportedProviders, getProviderDescriptor } from "./provider-registry";

const REQUIRED_LABELS = [
  "Gmail", "Google Workspace", "Outlook", "Hotmail", "Live Mail", "Microsoft 365", "Yahoo Mail",
  "Zoho Mail", "iCloud Mail", "Titan Email", "cPanel Webmail", "Roundcube-compatible",
];

test("registry has no fixed provider/account limitation and supports universal providers", () => {
  const providers = supportedProviders();
  assert.ok(providers.length >= 10);
  const providerKeys = new Set(providers.map((p) => p.provider));
  assert.ok(providerKeys.has("gmail"));
  assert.ok(providerKeys.has("titan"));
  assert.ok(providerKeys.has("microsoft"));
  assert.ok(providerKeys.has("imap"));
});

test("registry includes required providers", () => {
  const labels = EMAIL_PROVIDER_REGISTRY.map((p) => p.label);
  // Hotmail/Live Mail are Outlook domains; assert provider presence + domains.
  for (const required of REQUIRED_LABELS) {
    if (required === "Hotmail" || required === "Live Mail") continue;
    assert.ok(labels.some((l) => l === required || l.includes(required.split(" ")[0])), `missing provider ${required}`);
  }
  const outlook = getProviderDescriptor("outlook")!;
  assert.ok(outlook.domains.includes("hotmail.com"));
  assert.ok(outlook.domains.includes("live.com"));
});

test("known domains map to providers", () => {
  assert.equal(getProviderDescriptor("gmail")!.domains.includes("gmail.com"), true);
  assert.ok(EMAIL_PROVIDER_REGISTRY.some((p) => p.domains.includes("outlook.com")));
  assert.ok(EMAIL_PROVIDER_REGISTRY.some((p) => p.domains.includes("yahoo.com")));
  assert.ok(EMAIL_PROVIDER_REGISTRY.some((p) => p.domains.includes("zoho.com")));
  assert.ok(EMAIL_PROVIDER_REGISTRY.some((p) => p.domains.includes("icloud.com")));
});

test("Gmail/Google Workspace are OAuth-only; app-password-only providers flagged", () => {
  assert.equal(getProviderDescriptor("gmail")!.oauthOnly, true);
  assert.equal(getProviderDescriptor("google-workspace")!.oauthOnly, true);
  assert.equal(getProviderDescriptor("yahoo")!.appPasswordRequired, true);
  assert.equal(getProviderDescriptor("icloud")!.appPasswordRequired, true);
});

test("secure TLS server defaults", () => {
  const titan = getProviderDescriptor("titan")!;
  assert.equal(titan.serverDefaults.imapPort, 993);
  assert.equal(titan.serverDefaults.smtpPort, 465);
  assert.equal(titan.serverDefaults.imapTls, "tls");
  assert.equal(titan.serverDefaults.smtpTls, "tls");
});

test("manual fallback always offered; unsupported providers can use custom IMAP/SMTP", () => {
  assert.ok(getProviderDescriptor("custom-imap-smtp")!.manualFallback);
  assert.ok(EMAIL_PROVIDER_REGISTRY.filter((p) => !p.oauthOnly).every((p) => p.manualFallback === true));
});
