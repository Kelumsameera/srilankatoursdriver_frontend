"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Plus, Star } from "lucide-react";
import { Button, Card, ConfirmDialog, Input, Label, PageHeader } from "./ui";
import { AddAccountDialog } from "./email/AddAccountDialog";
import { emailApi, EmailApiError } from "@/lib/email/client";
import type { EmailAccountPublic } from "@/lib/email/types";

const PROVIDER_LABEL: Record<string, string> = { gmail: "Google", microsoft: "Microsoft", titan: "Titan", imap: "IMAP/SMTP" };
const AUTH_LABEL: Record<string, string> = { "oauth2-google": "Google sign-in", "oauth2-microsoft": "Microsoft sign-in", "app-password": "App password", password: "Password" };

function message(error: unknown, fallback: string) {
  return error instanceof EmailApiError || error instanceof Error ? error.message : fallback;
}

function when(value?: string) {
  return value ? new Date(value).toLocaleString() : "Never";
}

/** Account management: status, sync, credentials, default sender, disconnect/remove. Credentials never leave the server. */
export function EmailSettings() {
  const params = useSearchParams();
  const [accounts, setAccounts] = useState<EmailAccountPublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState<EmailAccountPublic | null>(null);
  const [confirm, setConfirm] = useState<{ account: EmailAccountPublic; action: "disconnect" | "remove" } | null>(null);

  const [version, setVersion] = useState(0);
  const load = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let active = true;
    emailApi
      .get<EmailAccountPublic[]>("/accounts")
      .then((list) => active && setAccounts(list))
      .catch((error: unknown) => active && toast.error(message(error, "Unable to load accounts")))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [version]);

  useEffect(() => {
    const connected = params.get("connected");
    const failed = params.get("oauth_error");
    if (connected) toast.success(`${connected === "microsoft" ? "Microsoft" : "Google"} account connected`);
    if (failed) toast.error(`${failed === "microsoft" ? "Microsoft" : "Google"} sign-in did not complete. Check that the server OAuth app is configured and try again.`);
  }, [params]);

  async function run(id: string, action: () => Promise<unknown>, success: string) {
    setBusy(id);
    try {
      await action();
      toast.success(success);
      load();
    } catch (error) {
      toast.error(message(error, "Action failed"));
    } finally {
      setBusy("");
    }
  }

  function oauthReconnectUrl(account: EmailAccountPublic) {
    const path = account.provider === "gmail" ? "google" : "microsoft";
    return `/api/admin/email/oauth/${path}?accountId=${encodeURIComponent(account.id)}&loginHint=${encodeURIComponent(account.emailAddress)}`;
  }

  async function confirmAction() {
    if (!confirm) return;
    const { account, action } = confirm;
    setConfirm(null);
    if (action === "disconnect") await run(account.id, () => emailApi.post(`/accounts/${encodeURIComponent(account.id)}/disconnect`, {}), "Account disconnected; mailbox messages were not touched");
    else await run(account.id, () => emailApi.del(`/accounts/${encodeURIComponent(account.id)}`), "Local account data removed; mailbox messages were not touched");
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Email accounts"
        description="Connect any number of personal or business mailboxes. Passwords and tokens are encrypted on the server and never shown again."
        actions={
          <Button onClick={() => setAddOpen(true)}>
            <Plus size={16} /> Add account
          </Button>
        }
      />
      <AddAccountDialog open={addOpen} onClose={() => setAddOpen(false)} onConnected={load} />
      {editing && <EditAccountDialog account={editing} onClose={() => setEditing(null)} onSaved={load} />}
      <ConfirmDialog
        open={!!confirm}
        title={confirm?.action === "remove" ? "Remove account from this workspace?" : "Disconnect account?"}
        message={
          confirm?.action === "remove"
            ? "Stored credentials, local drafts, signatures and sync state for this account will be deleted. Messages on the mail server are NOT deleted."
            : "Stored credentials will be deleted and syncing stops. Messages on the mail server are NOT deleted. You can reconnect later."
        }
        confirmLabel={confirm?.action === "remove" ? "Remove" : "Disconnect"}
        onConfirm={() => void confirmAction()}
        onCancel={() => setConfirm(null)}
      />
      <Card title="Connected accounts">
        {loading ? (
          <p className="p-6 text-sm text-slate-500">Loading…</p>
        ) : accounts.length === 0 ? (
          <div className="p-6 text-sm text-slate-500">
            No accounts yet.{" "}
            <button type="button" className="text-forest-800 underline" onClick={() => setAddOpen(true)}>
              Add your first account
            </button>
            .
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {accounts.map((account) => {
              const needsAttention = account.needsReauthentication || account.status === "error";
              return (
                <li key={account.id} className="grid gap-3 p-4 sm:p-5 lg:grid-cols-[1fr_auto]">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="truncate text-sm text-slate-900">{account.displayName}</strong>
                      <span className="truncate text-sm text-slate-500">&lt;{account.emailAddress}&gt;</span>
                      {account.isDefault && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-gold-100 px-2 py-0.5 text-[11px] font-semibold text-forest-900">
                          <Star size={11} /> Default sender
                        </span>
                      )}
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-slate-600 sm:grid-cols-4">
                      <div>
                        <dt className="text-slate-400">Provider</dt>
                        <dd>{PROVIDER_LABEL[account.provider] ?? account.provider}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-400">Sign-in</dt>
                        <dd>{AUTH_LABEL[account.authMethod ?? ""] ?? (account.provider === "titan" ? "Password" : "—")}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-400">Status</dt>
                        <dd className={`inline-flex items-center gap-1 ${account.connected && !needsAttention ? "text-forest-800" : "text-red-700"}`}>
                          {account.connected && !needsAttention ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                          {account.needsReauthentication ? "Needs reconnect" : account.status}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-400">Last successful sync</dt>
                        <dd>{when(account.lastSuccessfulSyncAt)}</dd>
                      </div>
                    </dl>
                    {account.servers && (
                      <p className="mt-1 text-[11px] text-slate-400">
                        IMAP {account.servers.imapHost}:{account.servers.imapPort} · SMTP {account.servers.smtpHost}:{account.servers.smtpPort} ({account.servers.smtpTlsMode === "starttls" ? "STARTTLS" : "TLS"})
                        {account.servers.separateSmtpCredentials ? " · separate SMTP login" : ""}
                      </p>
                    )}
                    {account.lastError && <p className="mt-1 text-xs text-red-600">Last error: {account.lastError}</p>}
                    <p className="mt-1 text-xs text-slate-500">
                      Signature: {account.signature ? account.signature.name : "none"} ·{" "}
                      <Link className="text-forest-800 underline" href="/admin/email/signatures">
                        Configure
                      </Link>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-start gap-2 lg:max-w-md lg:justify-end">
                    <Button variant="outline" size="sm" loading={busy === account.id} disabled={!!busy} onClick={() => void run(account.id, () => emailApi.post(`/accounts/${encodeURIComponent(account.id)}/test-connection`, {}), "Connection test completed")}>
                      Test
                    </Button>
                    <Button variant="outline" size="sm" disabled={!!busy || !account.connected} onClick={() => void run(account.id, () => emailApi.post(`/accounts/${encodeURIComponent(account.id)}/sync`, {}), "Synchronization requested")}>
                      Sync now
                    </Button>
                    {account.provider === "gmail" || account.provider === "microsoft" ? (
                      // Full-page navigation to the server OAuth start route (redirects to the provider).
                      <a href={oauthReconnectUrl(account)} className={`inline-flex min-h-9 items-center rounded-xl px-3 text-xs font-semibold ${needsAttention ? "bg-forest-800 text-white" : "border border-slate-300 text-slate-700"}`}>
                        Reconnect
                      </a>
                    ) : (
                      <Button variant={needsAttention ? "primary" : "outline"} size="sm" disabled={!!busy} onClick={() => setEditing(account)}>
                        Edit / credentials
                      </Button>
                    )}
                    {!account.isDefault && (
                      <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => void run(account.id, () => emailApi.post(`/accounts/${encodeURIComponent(account.id)}/default`, {}), "Default sender updated")}>
                        Set default
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" disabled={!!busy || !account.connected} onClick={() => setConfirm({ account, action: "disconnect" })}>
                      Disconnect
                    </Button>
                    <Button variant="danger" size="sm" disabled={!!busy} onClick={() => setConfirm({ account, action: "remove" })}>
                      Remove
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

/** Edit display name / credentials / servers for password-based accounts. New credentials are verified server-side before saving. */
function EditAccountDialog({ account, onClose, onSaved }: { account: EmailAccountPublic; onClose: () => void; onSaved: () => void }) {
  const [displayName, setDisplayName] = useState(account.displayName);
  const [password, setPassword] = useState("");
  const [imapHost, setImapHost] = useState(account.servers?.imapHost ?? "");
  const [smtpHost, setSmtpHost] = useState(account.servers?.smtpHost ?? "");
  const [smtpPort, setSmtpPort] = useState(String(account.servers?.smtpPort ?? 465));
  const [smtpPassword, setSmtpPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const generic = account.provider === "imap";

  async function save() {
    setSaving(true);
    try {
      const serversChanged = generic && (imapHost !== account.servers?.imapHost || smtpHost !== account.servers?.smtpHost || Number(smtpPort) !== account.servers?.smtpPort);
      await emailApi.patch(`/accounts/${encodeURIComponent(account.id)}`, {
        displayName,
        ...(password ? { password } : {}),
        ...(serversChanged ? { imapServer: { host: imapHost, port: 993 }, smtpServer: { host: smtpHost, port: Number(smtpPort), tlsMode: Number(smtpPort) === 587 ? "starttls" : "tls" } } : {}),
        ...(smtpPassword ? { smtpServer: { host: smtpHost, port: Number(smtpPort), tlsMode: Number(smtpPort) === 587 ? "starttls" : "tls", useSeparateCredentials: true, password: smtpPassword } } : {}),
      });
      toast.success(password || smtpPassword || serversChanged ? "Credentials verified and saved" : "Account updated");
      onSaved();
      onClose();
    } catch (error) {
      toast.error(message(error, "Unable to save"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="edit-account-title" className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-4">
      <div className="max-h-[95dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-5 shadow-xl sm:rounded-2xl">
        <h2 id="edit-account-title" className="mb-4 text-base font-semibold">
          Edit {account.emailAddress}
        </h2>
        <div className="space-y-3">
          <div>
            <Label htmlFor="edit-name">Display name</Label>
            <Input id="edit-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="edit-password" hint="Leave empty to keep the current password">
              New password or app password
            </Label>
            <Input id="edit-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {generic && (
            <>
              <div>
                <Label htmlFor="edit-imap">IMAP host (port 993, TLS)</Label>
                <Input id="edit-imap" value={imapHost} onChange={(e) => setImapHost(e.target.value)} />
              </div>
              <div className="grid grid-cols-[1fr_8rem] gap-2">
                <div>
                  <Label htmlFor="edit-smtp">SMTP host</Label>
                  <Input id="edit-smtp" value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} />
                </div>
                <div>
                  <Label htmlFor="edit-smtp-port">Port</Label>
                  <select id="edit-smtp-port" className="min-h-11 w-full rounded-xl border border-slate-300 px-2 text-sm" value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)}>
                    <option value="465">465 · TLS</option>
                    <option value="587">587 · STARTTLS</option>
                  </select>
                </div>
              </div>
              <div>
                <Label htmlFor="edit-smtp-password" hint="Only if outgoing mail uses a different password">
                  Separate SMTP password
                </Label>
                <Input id="edit-smtp-password" type="password" autoComplete="new-password" value={smtpPassword} onChange={(e) => setSmtpPassword(e.target.value)} />
              </div>
            </>
          )}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={saving} onClick={() => void save()}>
            Save
          </Button>
        </div>
      </div>
    </div>
  );
}
