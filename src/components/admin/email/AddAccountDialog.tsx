"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eye, EyeOff, Loader2, X } from "lucide-react";
import { EMAIL_PROVIDER_REGISTRY, type EmailAuthMethod, type EmailProviderDescriptor } from "@/lib/email/provider-registry";
import { emailApi } from "@/lib/email/client";

interface DetectionResult {
  providerId: string;
  label: string;
  suggestedServer?: { imapHost?: string; imapPort?: number; smtpHost?: string; smtpPort?: number; smtpTls?: "tls" | "starttls" };
  authMethods?: EmailAuthMethod[];
  confident?: boolean;
}

interface OAuthStatus {
  google: boolean;
  microsoft: boolean;
}

const AUTH_LABELS: Record<EmailAuthMethod, string> = {
  "app-password": "App password",
  password: "Password",
  "oauth2-google": "Sign in with Google",
  "oauth2-microsoft": "Sign in with Microsoft",
};

const input = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm focus:border-forest-700 focus:outline-none focus:ring-2 focus:ring-forest-700/20";

/**
 * Universal "Add account" flow: email → provider detection → supported auth only → (OAuth redirect
 * or password + auto/advanced servers) → test → connect. The server re-validates and re-tests before
 * saving, so an unverified configuration is never stored as connected.
 */
export function AddAccountDialog({ open, onClose, onConnected }: { open: boolean; onClose: () => void; onConnected?: (accountId?: string) => void }) {
  const [displayName, setDisplayName] = useState("");
  const [emailAddress, setEmailAddress] = useState("");
  const [providerId, setProviderId] = useState("custom-imap-smtp");
  const [authMethod, setAuthMethod] = useState<EmailAuthMethod>("app-password");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [imapUsername, setImapUsername] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("465");
  const [useSeparateSmtp, setUseSeparateSmtp] = useState(false);
  const [smtpUsername, setSmtpUsername] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [appendSent, setAppendSent] = useState(true);
  const [busy, setBusy] = useState<"" | "test" | "connect">("");
  const [error, setError] = useState("");
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [oauth, setOauth] = useState<OAuthStatus | null>(null);
  const detectRequest = useRef(0);
  const firstField = useRef<HTMLInputElement>(null);

  const provider: EmailProviderDescriptor | undefined = useMemo(() => EMAIL_PROVIDER_REGISTRY.find((p) => p.id === providerId), [providerId]);
  const methods = provider?.authMethods ?? ["app-password", "password"];
  const isOAuth = authMethod === "oauth2-google" || authMethod === "oauth2-microsoft";
  const smtpTls: "tls" | "starttls" = Number(smtpPort) === 587 ? "starttls" : "tls";

  useEffect(() => {
    if (!open) return;
    firstField.current?.focus();
    emailApi.get<OAuthStatus>("/oauth/status").then(setOauth).catch(() => setOauth({ google: false, microsoft: false }));
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const applyProvider = useCallback((id: string, suggested?: DetectionResult["suggestedServer"]) => {
    const descriptor = EMAIL_PROVIDER_REGISTRY.find((p) => p.id === id);
    setProviderId(id);
    setAuthMethod(descriptor?.authMethods[0] ?? "app-password");
    const server = suggested ?? descriptor?.serverDefaults;
    setImapHost(server?.imapHost ?? "");
    setImapPort(String(server?.imapPort ?? 993));
    setSmtpHost(server?.smtpHost ?? "");
    setSmtpPort(String(server?.smtpPort ?? 465));
    setTestResult(null);
    // Unknown/manual servers need the advanced fields visible.
    setAdvanced(!descriptor?.serverDefaults.imapHost && !(suggested?.imapHost));
  }, []);

  async function detect() {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailAddress)) return;
    const request = ++detectRequest.current;
    setDetecting(true);
    try {
      const result = await emailApi.get<DetectionResult>(`/provider-detection?email=${encodeURIComponent(emailAddress)}`);
      if (request !== detectRequest.current) return;
      applyProvider(result.providerId, result.suggestedServer);
    } catch {
      if (request === detectRequest.current) applyProvider("custom-imap-smtp");
    } finally {
      if (request === detectRequest.current) setDetecting(false);
    }
  }

  function configBody() {
    return {
      provider: "imap",
      emailAddress,
      displayName: displayName || emailAddress,
      password,
      authMethod,
      appendSent,
      imapServer: { host: imapHost.trim(), port: Number(imapPort) || 993, ...(imapUsername ? { username: imapUsername } : {}) },
      smtpServer: {
        host: smtpHost.trim(),
        port: Number(smtpPort) || 465,
        tlsMode: smtpTls,
        ...(useSeparateSmtp ? { useSeparateCredentials: true, username: smtpUsername || emailAddress, password: smtpPassword } : {}),
      },
    };
  }

  async function test() {
    setBusy("test");
    setError("");
    setTestResult(null);
    try {
      setTestResult(await emailApi.post<{ ok: boolean; message: string }>("/accounts/test-config", configBody()));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Connection test failed");
    } finally {
      setBusy("");
    }
  }

  async function connect() {
    setError("");
    setBusy("connect");
    try {
      const result = await emailApi.post<{ account: { id: string } }>("/accounts", configBody());
      setPassword("");
      setSmtpPassword("");
      onConnected?.(result.account.id);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Connection failed");
    } finally {
      setBusy("");
    }
  }

  if (!open) return null;
  const oauthAvailable = authMethod === "oauth2-google" ? oauth?.google : authMethod === "oauth2-microsoft" ? oauth?.microsoft : true;
  const ready = Boolean(emailAddress) && (isOAuth ? oauthAvailable : Boolean(password && imapHost && smtpHost && (!useSeparateSmtp || smtpPassword)));

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="add-account-title" className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="max-h-[95dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-4 text-sm shadow-xl sm:rounded-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="add-account-title" className="text-base font-semibold">Add email account</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100">
            <X size={16} />
          </button>
        </div>

        <label className="mb-2 block">
          Email address
          <input ref={firstField} type="email" autoComplete="off" value={emailAddress} onChange={(e) => setEmailAddress(e.target.value.trim())} onBlur={() => void detect()} className={input} placeholder="name@example.com" />
        </label>
        <label className="mb-2 block">
          Display name
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className={input} placeholder="Shown as the sender name" />
        </label>

        <label className="mb-1 block">
          Provider {detecting && <Loader2 size={12} className="ms-1 inline animate-spin" aria-label="Detecting provider" />}
          <select value={providerId} onChange={(e) => applyProvider(e.target.value)} className={input}>
            {EMAIL_PROVIDER_REGISTRY.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {provider?.notes && (
          <p className="mb-2 text-xs text-slate-500">
            {provider.notes}{" "}
            {provider.helpUrl && (
              <a className="text-forest-800 underline" href={provider.helpUrl} target="_blank" rel="noopener noreferrer">
                Setup help
              </a>
            )}
          </p>
        )}

        {methods.length > 1 && (
          <fieldset className="mb-2">
            <legend className="mb-1">Sign-in method</legend>
            <div className="flex flex-wrap gap-2">
              {methods.map((m) => (
                <label key={m} className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 ${authMethod === m ? "border-forest-700 bg-forest-50" : "border-slate-300"}`}>
                  <input type="radio" name="auth-method" value={m} checked={authMethod === m} onChange={() => setAuthMethod(m)} />
                  {AUTH_LABELS[m]}
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {isOAuth ? (
          <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
            {oauthAvailable === false ? (
              <p role="status">
                {authMethod === "oauth2-microsoft" ? "Microsoft" : "Google"} sign-in is not configured on this server yet. An administrator must register the OAuth app and set the server environment variables (see docs/email-oauth-setup.md).
              </p>
            ) : (
              <p>You will be redirected to {authMethod === "oauth2-microsoft" ? "Microsoft" : "Google"} to sign in and approve mail access. Your password is never shared with this site.</p>
            )}
          </div>
        ) : (
          <>
            <label className="mb-2 block">
              {provider?.appPasswordRequired ? "App password" : "Password or app password"}
              <span className="mt-1 flex gap-1">
                <input type={showPassword ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" className={`${input} mt-0`} />
                <button type="button" onClick={() => setShowPassword((s) => !s)} className="rounded-lg border border-slate-300 px-2 text-slate-600" aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword}>
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </span>
            </label>

            <button type="button" onClick={() => setAdvanced((a) => !a)} className="mb-2 text-xs text-forest-800 underline" aria-expanded={advanced}>
              {advanced ? "Hide" : "Show"} server settings
            </button>

            {advanced && (
              <div className="mb-2 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <p className="text-[11px] font-semibold text-slate-500">Incoming mail (IMAP) — port 993, TLS</p>
                <div className="grid grid-cols-[1fr_5rem] gap-2">
                  <input aria-label="IMAP host" placeholder="imap.example.com" value={imapHost} onChange={(e) => setImapHost(e.target.value)} className={`${input} mt-0`} />
                  <input aria-label="IMAP port" value={imapPort} readOnly className={`${input} mt-0 bg-slate-100`} title="IMAP requires port 993 with TLS" />
                </div>
                <input aria-label="IMAP username" placeholder="Username (defaults to email address)" value={imapUsername} onChange={(e) => setImapUsername(e.target.value)} className={`${input} mt-0`} />
                <p className="text-[11px] font-semibold text-slate-500">Outgoing mail (SMTP)</p>
                <div className="grid grid-cols-[1fr_9rem] gap-2">
                  <input aria-label="SMTP host" placeholder="smtp.example.com" value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} className={`${input} mt-0`} />
                  <select aria-label="SMTP port and security" value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} className={`${input} mt-0`}>
                    <option value="465">465 · TLS</option>
                    <option value="587">587 · STARTTLS</option>
                  </select>
                </div>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={useSeparateSmtp} onChange={(e) => setUseSeparateSmtp(e.target.checked)} /> Separate outgoing username / password
                </label>
                {useSeparateSmtp && (
                  <div className="grid grid-cols-2 gap-2">
                    <input aria-label="SMTP username" placeholder="SMTP username" value={smtpUsername} onChange={(e) => setSmtpUsername(e.target.value)} className={`${input} mt-0`} />
                    <input aria-label="SMTP password" type="password" placeholder="SMTP password" value={smtpPassword} onChange={(e) => setSmtpPassword(e.target.value)} className={`${input} mt-0`} autoComplete="new-password" />
                  </div>
                )}
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={appendSent} onChange={(e) => setAppendSent(e.target.checked)} /> Save a copy of sent mail to the Sent folder
                </label>
              </div>
            )}
          </>
        )}

        {testResult && (
          <p role="status" className={`mb-2 rounded-lg px-2.5 py-1.5 text-xs ${testResult.ok ? "bg-forest-50 text-forest-800" : "bg-red-50 text-red-700"}`}>
            {testResult.message}
          </p>
        )}
        {error && (
          <p role="alert" className="mb-2 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs text-red-700">
            {error}
          </p>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-9 rounded-lg border border-slate-300 px-3">
            Cancel
          </button>
          {!isOAuth && (
            <button type="button" onClick={() => void test()} disabled={!ready || !!busy} className="min-h-9 rounded-lg border border-forest-700 px-3 text-forest-800 disabled:opacity-40">
              {busy === "test" ? "Testing…" : "Test connection"}
            </button>
          )}
          {isOAuth ? (
            ready ? (
              // Full-page navigation to the server OAuth start route, which redirects to the provider.
              <a href={`/api/admin/email/oauth/${authMethod === "oauth2-google" ? "google" : "microsoft"}?loginHint=${encodeURIComponent(emailAddress)}`} className="inline-flex min-h-9 items-center rounded-lg bg-forest-800 px-3 font-semibold text-white">
                Continue to {authMethod === "oauth2-google" ? "Google" : "Microsoft"}
              </a>
            ) : (
              <button type="button" disabled className="min-h-9 rounded-lg bg-forest-800 px-3 font-semibold text-white opacity-40">
                Continue
              </button>
            )
          ) : (
            <button type="button" onClick={() => void connect()} disabled={!ready || !!busy} className="min-h-9 rounded-lg bg-forest-800 px-3 font-semibold text-white disabled:opacity-40">
              {busy === "connect" ? "Verifying & connecting…" : "Connect account"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
