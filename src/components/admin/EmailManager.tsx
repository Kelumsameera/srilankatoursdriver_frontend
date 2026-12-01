"use client";

/* eslint-disable react-hooks/set-state-in-effect */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Archive,
  ChevronDown,
  Clock,
  Folder,
  Send,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  FolderInput,
  Forward,
  Inbox,
  Mail,
  MailOpen,
  Paperclip,
  PenSquare,
  RefreshCw,
  Reply,
  ReplyAll,
  Search,
  Settings,
  ShieldAlert,
  Star,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import DOMPurify from "dompurify";
import { ConfirmDialog, ErrorBlock, LoadingBlock, StatusBadge } from "./ui";
import { EmailComposer, type ComposeInitial } from "./EmailComposer";
import { emailApi, EmailApiError } from "@/lib/email/client";
import type { EmailAccountPublic, EmailAttachmentMeta, EmailDraft, EmailFolder, EmailListResult, EmailMessage } from "@/lib/email/types";

const PAGE = 25;
/** Background list refresh while the tab is visible (5 min); manual Refresh is always available. */
const AUTO_REFRESH_MS = 5 * 60_000;
/** Pseudo account id for the unified "All inboxes" view. */
const UNIFIED = "__all__";
/** Stable composite identity: message ids are only unique within one account. */
const keyOf = (m: Pick<EmailMessage, "accountId" | "id">) => `${m.accountId}:${m.id}`;
const control = "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-35";
const field = "min-h-8 min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-800";
const kinds: Record<string, EmailFolder["kind"]> = { INBOX: "inbox", SENT: "sent", DRAFT: "drafts", STARRED: "starred", ARCHIVE: "archive", SPAM: "spam", TRASH: "trash", ALL: "all" };
const names: Record<string, string> = {
  INBOX: "Inbox",
  SENT: "Sent",
  DRAFT: "Drafts (mailbox)",
  LOCAL_DRAFTS: "Saved drafts",
  STARRED: "Starred",
  ARCHIVE: "Archive",
  SPAM: "Spam",
  TRASH: "Trash",
  ALL: "All Mail",
};
const initialFilters = { from: "", to: "", subject: "", since: "", before: "", unreadOnly: false, starredOnly: false, hasAttachment: false };
type Action = "read" | "unread" | "starred" | "unstarred" | "archive" | "trash" | "restore" | "spam" | "move";
type Change = { action: Action; spam?: boolean; destination?: string };
const errorText = (e: unknown) => (e instanceof EmailApiError || e instanceof Error ? e.message : "Email request failed");
const addresses = (items: EmailMessage["from"]) => items.map((a) => a.name || a.address).join(", ");
const addressList = (items: EmailMessage["from"]) => items.map((a) => a.address).join(", ");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
function dateLabel(value: string) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
}
function attachmentUrl(m: EmailMessage, a: EmailAttachmentMeta) {
  return `/api/admin/email/accounts/${encodeURIComponent(m.accountId)}/messages/${encodeURIComponent(m.id)}/attachments/${encodeURIComponent(a.id ?? a.providerAttachmentId ?? a.filename)}?folder=${encodeURIComponent(m.folder)}`;
}
function sizeLabel(n: number) {
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`;
}

import { AddAccountDialog } from "./email/AddAccountDialog";

export function EmailManager() {
  const router = useRouter();
  const params = useSearchParams();
  const folder = params.get("folder") || "INBOX";
  const [accounts, setAccounts] = useState<EmailAccountPublic[]>([]);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [accountLoading, setAccountLoading] = useState(true);
  const [accountError, setAccountError] = useState("");
  const [folders, setFolders] = useState<EmailFolder[]>([]);
  const [folderReady, setFolderReady] = useState(false);
  const [messages, setMessages] = useState<EmailMessage[]>([]);
  const [drafts, setDrafts] = useState<EmailDraft[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<EmailMessage | null>(null);
  const [reading, setReading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(initialFilters);
  const [advanced, setAdvanced] = useState(false);
  const [folderEditor, setFolderEditor] = useState(false);
  const [mobileFolders, setMobileFolders] = useState(false);
  const [confirmFolderDelete, setConfirmFolderDelete] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [renameId, setRenameId] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [compose, setCompose] = useState<ComposeInitial | null>(null);
  const [confirm, setConfirm] = useState<{ items: EmailMessage[]; change: Change; title: string } | null>(null);
  const [details, setDetails] = useState(false);
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);
  const listRequest = useRef(0);
  const readRequest = useRef(0);
  const scope = useRef(0);
  const unified = accountId === UNIFIED;
  const account = accounts.find((a) => a.id === accountId);
  const connectedAccounts = accounts.filter((a) => a.status === "connected");
  const connected = unified ? connectedAccounts.length > 0 : account?.status === "connected";
  const inScope = (m: EmailMessage) => unified || m.accountId === accountId;
  const accountOf = (id: string) => accounts.find((a) => a.id === id);
  const unifiedCursors = useRef(new Map<number, string>());
  const accountsRef = useRef(accounts);
  useEffect(() => {
    accountsRef.current = accounts;
  }, [accounts]);
  const isDraft = folder === "LOCAL_DRAFTS";
  const isGmail = account?.provider === "gmail";
  const physicalFolder = isGmail ? folder : (folders.find((f) => f.kind === kinds[folder])?.path ?? (folder === "STARRED" ? "INBOX" : folder === "SENT" ? "Sent" : folder));
  const unsupported = folderReady && !isGmail && ["ARCHIVE", "ALL", "SPAM", "TRASH", "DRAFT"].includes(folder) && !folders.some((f) => f.kind === kinds[folder]);
  const folderLabel = names[folder] ?? folders.find((f) => f.path === folder)?.name ?? folder;
  const selectedIndex = selected ? messages.findIndex((m) => keyOf(m) === keyOf(selected)) : -1;
  const bulk = messages.filter((m) => checked.has(keyOf(m)));
  const allChecked = messages.length > 0 && bulk.length === messages.length;

  const loadAccounts = useCallback(async () => {
    setAccountLoading(true);
    setAccountError("");
    try {
      const list = await emailApi.get<EmailAccountPublic[]>("/accounts");
      setAccounts(list);
      setAccountId((current) =>
        current === UNIFIED || list.some((a) => a.id === current)
          ? current
          : list.filter((a) => a.status === "connected").length > 1
            ? UNIFIED
            : (list.find((a) => a.status === "connected")?.id ?? list[0]?.id ?? ""),
      );
    } catch (e) {
      setAccountError(errorText(e));
    } finally {
      setAccountLoading(false);
    }
  }, []);
  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    scope.current++;
    readRequest.current++;
    listRequest.current++;
    setSelected(null);
    setReading(false);
    setChecked(new Set());
    setOffset(0);
    setMessages([]);
    setDrafts([]);
    setTotal(0);
    setHasMore(false);
    setError("");
    setConfirm(null);
    setPreview(null);
    setFolderEditor(false);
    setFolderName("");
    setRenameId("");
    unifiedCursors.current.clear();
  }, [accountId, folder]);
  const loadFolders = useCallback(async () => {
    if (!accountId || !connected) return;
    if (unified) {
      setFolderReady(true);
      return;
    }
    const current = scope.current;
    try {
      const list = await emailApi.get<EmailFolder[]>(`/accounts/${encodeURIComponent(accountId)}/folders`);
      if (current === scope.current) setFolders(list);
    } catch (e) {
      if (current === scope.current) toast.error(errorText(e));
    } finally {
      if (current === scope.current) setFolderReady(true);
    }
  }, [accountId, connected, unified]);
  useEffect(() => {
    setFolders([]);
    setFolderReady(false);
  }, [accountId]);
  useEffect(() => {
    void loadFolders();
  }, [loadFolders, folder]);
  const load = useCallback(
    async (quiet = false) => {
      if (!connected || !folderReady || !accountId || unsupported) {
        setLoading(false);
        return;
      }
      const request = ++listRequest.current;
      if (!quiet) setLoading(true);
      setError("");
      try {
        if (isDraft) {
          const list = await emailApi.get<EmailDraft[]>(`/accounts/${encodeURIComponent(accountId)}/drafts`);
          if (request !== listRequest.current) return;
          const visible = list
            .filter((d) => d.status === "draft" || d.status === "failed")
            .filter((d) => !query || `${d.subject} ${d.text} ${addressList(d.to)}`.toLowerCase().includes(query.toLowerCase()));
          setDrafts(visible.slice(offset, offset + PAGE));
          setTotal(visible.length);
          setHasMore(offset + PAGE < visible.length);
          return;
        }
        if (unified) {
          const uq = new URLSearchParams({ folder: "INBOX", limit: String(PAGE) });
          const cursor = unifiedCursors.current.get(offset);
          if (offset > 0 && !cursor) {
            setOffset(0);
            return;
          }
          if (cursor) uq.set("cursor", cursor);
          if (query) uq.set("search", query);
          for (const k of ["unreadOnly", "starredOnly", "hasAttachment"] as const) if (filters[k]) uq.set(k, "true");
          const result = await emailApi.get<{ items: EmailMessage[]; hasMore: boolean; nextCursor?: string; failures: { accountId: string; message: string }[] }>(`/unified?${uq}`);
          if (request !== listRequest.current) return;
          if (result.nextCursor) unifiedCursors.current.set(offset + PAGE, result.nextCursor);
          setMessages(result.items);
          setTotal(offset + result.items.length + (result.hasMore ? 1 : 0));
          setHasMore(result.hasMore);
          for (const f of result.failures) toast.error(`${accountsRef.current.find((a) => a.id === f.accountId)?.emailAddress ?? "A mailbox"}: ${f.message}`, { id: `unified-${f.accountId}` });
          return;
        }
        const q = new URLSearchParams({ folder: physicalFolder, offset: String(offset), limit: String(PAGE) });
        if (query) q.set("search", query);
        for (const [k, v] of Object.entries(filters)) if (v) q.set(k, String(v));
        if (!isGmail && folder === "STARRED" && !folders.some((f) => f.kind === "starred")) q.set("starredOnly", "true");
        const result = await emailApi.get<EmailListResult>(`/accounts/${encodeURIComponent(accountId)}/messages?${q}`);
        if (request !== listRequest.current) return;
        setMessages(result.items);
        setTotal(result.total);
        setHasMore(result.hasMore);
      } catch (e) {
        if (request === listRequest.current) setError(errorText(e));
      } finally {
        if (request === listRequest.current) setLoading(false);
      }
    },
    [accountId, connected, folderReady, unsupported, isDraft, query, offset, physicalFolder, filters, isGmail, folder, folders, unified],
  );
  const invalidateListRequest = useCallback(() => {
    listRequest.current += 1;
  }, []);

  useEffect(() => {
    void load();
    return invalidateListRequest;
  }, [load, invalidateListRequest]);
  useEffect(() => {
    // Conservative background refresh: each list load opens live provider connections (serverless CPU).
    // The unified view fans out to every account, so it refreshes only on demand.
    if (!connected || busy || selected || reading || unified) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [connected, busy, selected, reading, unified, load]);

  function navigate(next: string) {
    if (busy) return;
    setMobileFolders(false);
    const q = new URLSearchParams(params.toString());
    q.set("folder", next);
    router.push(`/admin/email?${q}`, { scroll: false });
  }
  function closeMessage() {
    readRequest.current++;
    setSelected(null);
    setReading(false);
    setPreview(null);
  }
  function page(next: number) {
    closeMessage();
    setChecked(new Set());
    setOffset(Math.max(0, next));
  }
  function changeSearch(value: string) {
    setSearch(value);
    page(0);
  }
  function changeFilter<K extends keyof typeof initialFilters>(key: K, value: (typeof initialFilters)[K]) {
    setFilters((f) => ({ ...f, [key]: value }));
    page(0);
  }
  async function refresh() {
    if (!connected || busy) return;
    const current = scope.current;
    setBusy(true);
    try {
      if (unified) await Promise.allSettled(connectedAccounts.map((a) => emailApi.post(`/accounts/${encodeURIComponent(a.id)}/sync`, {})));
      else await emailApi.post(`/accounts/${encodeURIComponent(accountId)}/sync`, {});
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      if (current === scope.current) await Promise.all([load(true), loadFolders(), loadAccounts()]);
      setBusy(false);
    }
  }
  async function mutate(m: EmailMessage, change: Change) {
    await emailApi.patch(`/accounts/${encodeURIComponent(m.accountId)}/messages/${encodeURIComponent(m.id)}`, { folder: m.folder, ...change });
  }
  async function openMessage(m: EmailMessage) {
    if (busy || !inScope(m)) return;
    const request = ++readRequest.current;
    setReading(true);
    setSelected(null);
    setDetails(false);
    setPreview(null);
    try {
      const full = await emailApi.get<EmailMessage>(`/accounts/${encodeURIComponent(m.accountId)}/messages/${encodeURIComponent(m.id)}?folder=${encodeURIComponent(m.folder)}`);
      if (request !== readRequest.current) return;
      setSelected(full);
      if (!full.read) {
        try {
          await mutate(full, { action: "read" });
          if (request === readRequest.current) {
            setSelected((s) => (s && keyOf(s) === keyOf(full) ? { ...s, read: true } : s));
            setMessages((list) => list.map((x) => (keyOf(x) === keyOf(full) ? { ...x, read: true } : x)));
          }
        } catch (e) {
          toast.error(errorText(e));
        }
      }
    } catch (e) {
      if (request === readRequest.current) toast.error(errorText(e));
    } finally {
      if (request === readRequest.current) setReading(false);
    }
  }
  async function apply(items: EmailMessage[], change: Change) {
    if (!items.length || busy || !items.every(inScope)) return;
    const current = scope.current;
    setBusy(true);
    const successes = new Set<string>();
    try {
      for (const m of items) {
        if (current !== scope.current) break;
        try {
          await mutate(m, change);
          successes.add(keyOf(m));
        } catch (e) {
          toast.error(errorText(e));
        }
      }
      if (current !== scope.current) return;
      setChecked((prev) => new Set([...prev].filter((id) => !successes.has(id))));
      if (selected && successes.has(keyOf(selected))) {
        if (["archive", "trash", "restore", "spam", "move", "unread"].includes(change.action)) closeMessage();
        else setSelected((s) => (s ? { ...s, ...(change.action === "read" ? { read: true } : { starred: change.action === "starred" }) } : s));
      }
      if (successes.size) toast.success(`${successes.size} message(s) updated`);
      await load(true);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  async function saveFolder() {
    if (!connected || busy || !folderName.trim()) return;
    const current = scope.current;
    setBusy(true);
    try {
      const base = `/accounts/${encodeURIComponent(accountId)}/folders`;
      if (renameId) await emailApi.patch(`${base}/${encodeURIComponent(renameId)}`, { name: folderName.trim() });
      else await emailApi.post(base, { name: folderName.trim() });
      if (current !== scope.current) return;
      setFolderEditor(false);
      setFolderName("");
      setRenameId("");
      await loadFolders();
      toast.success("Folder saved");
      if (renameId && !isGmail) router.push("/admin/email?folder=INBOX", { scroll: false });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function deleteFolder() {
    if (!connected || busy || !renameId) return;
    const current = scope.current;
    setBusy(true);
    try {
      await emailApi.del(`/accounts/${encodeURIComponent(accountId)}/folders/${encodeURIComponent(renameId)}`);
      if (current !== scope.current) return;
      setFolderEditor(false);
      setFolderName("");
      setRenameId("");
      await loadFolders();
      toast.success("Folder deleted");
      if (folder === renameId) router.push("/admin/email?folder=INBOX", { scroll: false });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
      setConfirmFolderDelete(false);
    }
  }
  function trash(items: EmailMessage[]) {
    setConfirm({ items, change: { action: "trash" }, title: "Move messages to Trash?" });
  }
  function start(initial: ComposeInitial = {}) {
    if (!connected || compose) return;
    const fallback = connectedAccounts.find((a) => a.isDefault)?.id ?? connectedAccounts[0]?.id ?? "";
    setCompose({ accountId: unified ? fallback : accountId, ...initial });
  }
  function reply(all = false) {
    if (!selected) return;
    const own = accountOf(selected.accountId)?.emailAddress.toLowerCase();
    const to = [...new Set(selected.from.map((a) => a.address).filter((a) => a.toLowerCase() !== own))];
    if (!to.length) to.push(...selected.to.map((a) => a.address).filter((a) => a.toLowerCase() !== own));
    const cc = all
      ? [...new Set([...selected.to, ...selected.cc].map((a) => a.address).filter((a) => a.toLowerCase() !== own && !to.some((t) => t.toLowerCase() === a.toLowerCase())))].join(", ")
      : "";
    start({
      // Reply from the account that received the message (the composer still lets an authorized identity be chosen).
      accountId: selected.accountId,
      to: to.join(", "),
      cc,
      subject: /^re:/i.test(selected.subject) ? selected.subject : `Re: ${selected.subject}`,
      html: `<br><blockquote>${esc(selected.text).replace(/\n/g, "<br>")}</blockquote>`,
      inReplyTo: selected.messageId,
      references: selected.references,
      threadId: selected.threadId,
    });
  }
  function forward() {
    if (selected)
      start({ accountId: selected.accountId, subject: /^fwd:/i.test(selected.subject) ? selected.subject : `Fwd: ${selected.subject}`, html: `<br><blockquote>${esc(selected.text).replace(/\n/g, "<br>")}</blockquote>` });
  }
  const targets = (selected ? [selected] : bulk).filter(inScope);
  const inSpam = folder === "SPAM" || folders.some((f) => f.path === physicalFolder && f.kind === "spam");
  const inTrash = folder === "TRASH" || folders.some((f) => f.path === physicalFolder && f.kind === "trash");
  const moveFolders = folders
    .filter((f) => (f.kind === "custom" && (!isGmail || f.id.startsWith("Label_"))) || (!isGmail && ["inbox", "archive"].includes(f.kind)))
    .filter((f) => f.path !== physicalFolder);
  const labelOptions = unified ? [] : [
    ...Object.keys(names).map((id) => ({ id, name: id === "STARRED" && !isGmail && !folders.some((f) => f.kind === "starred") ? "Starred (Inbox)" : names[id] })),
    ...folders.filter((f) => f.kind === "custom").map((f) => ({ id: f.path, name: f.name })),
      ];

  function switchAccount(id: string) {
    if (id === accountId || busy || compose) return;
    scope.current++;
    listRequest.current++;
    readRequest.current++;
    setFolderReady(false);
    setFolders([]);
    setSelected(null);
    setReading(false);
    setChecked(new Set());
    setMessages([]);
    setMobileFolders(false);
    setAccountId(id);
  }
  const unifiedUnread = connectedAccounts.reduce((n, a) => n + a.unreadCount, 0);
  const dot = (a: EmailAccountPublic) =>
    a.status !== "connected" ? (a.status === "error" ? "bg-red-500" : "bg-slate-400") : a.needsReauthentication ? "bg-amber-500" : "bg-emerald-500";

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-2 font-sans text-xs">
      <AddAccountDialog open={addAccountOpen} onClose={() => setAddAccountOpen(false)} onConnected={() => { void emailApi.get<EmailAccountPublic[]>("/accounts").then(setAccounts).catch(() => undefined); }} />
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2">
        <button
          className="inline-flex min-h-9 items-center gap-2 rounded-xl bg-forest-800 px-4 text-xs font-semibold text-white disabled:opacity-40 md:hidden"
          disabled={!connected || !!compose}
          onClick={() => start()}
        >
          <PenSquare size={16} /> Compose
        </button>
        <button
          className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-slate-300 px-3 text-xs font-semibold md:hidden"
          onClick={() => setAddAccountOpen(true)}
        >
          Add account
        </button>
        <select
          aria-label="Email account"
          className={`${field} max-w-70 flex-1`}
          value={accountId}
          disabled={busy || !!compose}
          onChange={(e) => switchAccount(e.target.value)}
        >
          {connectedAccounts.length > 1 && <option value={UNIFIED}>All inboxes ({connectedAccounts.length} accounts)</option>}
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.emailAddress}
            </option>
          ))}
        </select>
        {account && (
          <>
            <span className="uppercase text-[10px] text-slate-500">{account.provider}</span>
            <StatusBadge status={account.status} />
            <span className="text-[11px] text-slate-500">{account.unreadCount} unread</span>
          </>
        )}
        <div className="flex-1" />
        <Link className={control} href="/admin/email/settings">
          <Settings size={15} /> Settings
        </Link>
      </div>
      {accountLoading && !accounts.length ? (
        <LoadingBlock />
      ) : accountError ? (
        <ErrorBlock message={accountError} onRetry={() => void loadAccounts()} />
      ) : !connected ? (
        <div className="rounded-xl border p-8 text-center text-slate-500">
          Connect an email account in{" "}
          <Link className="underline" href="/admin/email/settings">
            Email Settings
          </Link>
          .
        </div>
      ) : (
        <>
          <div className="relative flex min-h-0 min-w-0 flex-1 gap-2">
            <aside
              aria-label="Email folders"
              className={`${mobileFolders ? "flex absolute inset-y-0 inset-s-0 z-30 shadow-xl" : "hidden"} w-44 shrink-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white md:static md:flex md:shadow-none`}
            >
              <div className="flex min-h-9 items-center justify-between border-b border-slate-100 px-2.5">
                <span className="text-[11px] font-semibold text-slate-500">Mail folders</span>
                <button
                  type="button"
                  className="rounded p-1 text-slate-500 hover:bg-slate-100"
                  title={unified ? "Select one account to manage its folders" : "Manage folders"}
                  aria-label="Manage folders"
                  disabled={busy || unified}
                  onClick={() => {
                    setFolderEditor((v) => !v);
                    setMobileFolders(false);
                  }}
                >
                  <Settings size={14} />
                </button>
              </div>
              <div className="shrink-0 p-1.5">
                <button
                  type="button"
                  className="inline-flex min-h-9 w-full items-center justify-center gap-2 rounded-lg bg-forest-800 text-xs font-semibold text-white disabled:opacity-40"
                  disabled={!connected || !!compose}
                  onClick={() => {
                    setMobileFolders(false);
                    start();
                  }}
                >
                  <PenSquare size={15} /> Compose
                </button>
              </div>
              <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
                {connectedAccounts.length > 1 && (
                  <button
                    type="button"
                    aria-current={unified ? "page" : undefined}
                    disabled={busy || !!compose}
                    onClick={() => switchAccount(UNIFIED)}
                    className={`mb-1 flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-start text-[11px] disabled:opacity-40 ${unified ? "bg-forest-50 font-semibold text-forest-800" : "text-slate-600 hover:bg-slate-100"}`}
                  >
                    <Mail size={14} className="shrink-0" />
                    <span className="min-w-0 flex-1 truncate">All inboxes</span>
                    {unifiedUnread > 0 && <span className="shrink-0 text-[10px] font-semibold">{unifiedUnread}</span>}
                  </button>
                )}
                {labelOptions.map((f) => {
                  const Icon =
                    (
                      { INBOX: Inbox, SENT: Send, DRAFT: FileText, LOCAL_DRAFTS: FileText, STARRED: Star, ARCHIVE: Archive, SPAM: ShieldAlert, TRASH: Trash2, ALL: Mail } as Record<
                        string,
                        typeof Inbox
                      >
                    )[f.id] ?? (/scheduled/i.test(f.name) ? Clock : Folder);
                  const active = folder === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      title={f.name}
                      aria-current={active ? "page" : undefined}
                      disabled={busy}
                      onClick={() => navigate(f.id)}
                      className={`flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-start text-[11px] disabled:opacity-40 ${active ? "bg-forest-50 font-semibold text-forest-800" : "text-slate-600 hover:bg-slate-100"}`}
                    >
                      <Icon size={14} className="shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{f.name}</span>
                      {f.id === "INBOX" && (unified ? connectedAccounts.reduce((n, a) => n + a.unreadCount, 0) : account?.unreadCount) ? <span className="shrink-0 text-[10px] font-semibold">{unified ? connectedAccounts.reduce((n, a) => n + a.unreadCount, 0) : account?.unreadCount}</span> : null}
                    </button>
                  );
                })}
                <p className="px-2 pb-1 pt-3 text-[10px] font-semibold tracking-wide text-slate-400">ACCOUNTS</p>
                {accounts.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    title={`${a.emailAddress} (${a.status}${a.needsReauthentication ? ", reconnect required" : ""})`}
                    aria-current={accountId === a.id ? "page" : undefined}
                    disabled={busy || !!compose}
                    onClick={() => switchAccount(a.id)}
                    className={`flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-start text-[11px] disabled:opacity-40 ${accountId === a.id ? "bg-forest-50 font-semibold text-forest-800" : "text-slate-600 hover:bg-slate-100"}`}
                  >
                    <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${dot(a)}`} />
                    <span className="min-w-0 flex-1 truncate">{a.displayName || a.emailAddress}</span>
                    {a.unreadCount > 0 && <span className="shrink-0 text-[10px] font-semibold">{a.unreadCount}</span>}
                  </button>
                ))}
                <button type="button" className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-start text-[11px] text-forest-700 hover:bg-slate-100" onClick={() => setAddAccountOpen(true)}>
                  + Add account
                </button>
                <Link className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-[11px] text-slate-600 hover:bg-slate-100" href="/admin/email/settings">
                  <Settings size={13} /> Settings
                </Link>
              </nav>
            </aside>
            {mobileFolders && <button type="button" aria-label="Close folder panel" className="absolute inset-0 z-20 bg-black/20 md:hidden" onClick={() => setMobileFolders(false)} />}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
              <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2">
                <button type="button" className={`${control} md:hidden`} disabled={busy} aria-expanded={mobileFolders} onClick={() => setMobileFolders((v) => !v)}>
                  <Inbox size={14} /> {folderLabel} <ChevronDown size={12} />
                </button>
                <div className="flex min-h-9 min-w-40 flex-1 items-center gap-2 rounded-full border border-slate-200 bg-slate-100 px-3">
                  <Search size={15} />
                  <input
                    aria-label="Search mail"
                    className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                    placeholder="Search mail"
                    disabled={busy}
                    value={search}
                    onChange={(e) => changeSearch(e.target.value)}
                  />
                  {search && (
                    <button className={control} disabled={busy} onClick={() => changeSearch("")}>
                      Clear
                    </button>
                  )}
                  <button className={control} onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced} disabled={isDraft || busy}>
                    Filters
                  </button>
                </div>
              </div>
              {folderEditor && (
                <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white p-2">
                  <select
                    aria-label="Folder to rename"
                    className={field}
                    value={renameId}
                    disabled={busy}
                    onChange={(e) => {
                      setRenameId(e.target.value);
                      setFolderName(folders.find((f) => f.id === e.target.value)?.name ?? "");
                    }}
                  >
                    <option value="">Create folder / label</option>
                    {folders
                      .filter((f) => f.kind === "custom" && (!isGmail || f.id.startsWith("Label_")))
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                  </select>
                  <input aria-label="Folder name" className={field} placeholder="Folder name" maxLength={120} value={folderName} disabled={busy} onChange={(e) => setFolderName(e.target.value)} />
                  <button className={control} disabled={busy || !folderName.trim()} onClick={() => void saveFolder()}>
                    {renameId ? "Rename" : "Create"}
                  </button>
                  {renameId && (
                    <button className={`${control} text-red-600`} disabled={busy} onClick={() => setConfirmFolderDelete(true)}>
                      <Trash2 size={14} /> Delete
                    </button>
                  )}
                  <button className={control} disabled={busy} onClick={() => setFolderEditor(false)}>
                    Cancel
                  </button>
                </div>
              )}
              {advanced && !isDraft && (
                <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white p-2">
                  {(["from", "to", "subject", "since", "before"] as const).map((k) => (
                    <label key={k} className="flex items-center gap-1 capitalize text-[11px]">
                      {k}
                      <input className={field} type={k === "since" || k === "before" ? "date" : "text"} disabled={busy} value={filters[k]} onChange={(e) => changeFilter(k, e.target.value)} />
                    </label>
                  ))}
                  {(["unreadOnly", "starredOnly", "hasAttachment"] as const).map((k, i) => (
                    <label className="flex items-center gap-1" key={k}>
                      <input type="checkbox" checked={filters[k]} disabled={busy} onChange={(e) => changeFilter(k, e.target.checked)} />
                      {["Unread", "Starred", "Attachment"][i]}
                    </label>
                  ))}
                  <button
                    className={control}
                    disabled={busy}
                    onClick={() => {
                      setFilters(initialFilters);
                      page(0);
                    }}
                  >
                    Reset
                  </button>
                </div>
              )}
              <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
                <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1 border-b border-slate-200 px-3">
                  {selected || reading ? (
                    <button className={control} title="Close message" aria-label="Close message" onClick={closeMessage}>
                      <ArrowLeft size={17} />
                    </button>
                  ) : (
                    !isDraft && (
                      <input
                        className="mx-2"
                        type="checkbox"
                        aria-label="Select all messages"
                        disabled={busy || loading}
                        checked={allChecked}
                        onChange={() => setChecked(allChecked ? new Set() : new Set(messages.map(keyOf)))}
                      />
                    )
                  )}
                  <button className={control} title="Refresh" disabled={busy || reading} onClick={() => void refresh()}>
                    <RefreshCw size={15} className={busy ? "animate-spin" : ""} />
                  </button>
                  {!isDraft && (
                    <>
                      <button className={control} title="Archive" disabled={busy || !targets.length || inTrash || inSpam} onClick={() => void apply(targets, { action: "archive" })}>
                        <Archive size={16} />
                      </button>
                      <button
                        className={control}
                        title={inSpam ? "Not spam" : "Report spam"}
                        disabled={busy || !targets.length || inTrash}
                        onClick={() => void apply(targets, { action: "spam", spam: !inSpam })}
                      >
                        <ShieldAlert size={16} />
                      </button>
                      <button className={control} title="Move to Trash" disabled={busy || !targets.length || inTrash} onClick={() => trash(targets)}>
                        <Trash2 size={16} />
                      </button>
                      {inTrash && (
                        <button className={control} disabled={busy || !targets.length} onClick={() => void apply(targets, { action: "restore" })}>
                          Restore
                        </button>
                      )}
                      <button className={control} title="Mark read" disabled={busy || !targets.length} onClick={() => void apply(targets, { action: "read" })}>
                        <MailOpen size={16} />
                      </button>
                      <button className={control} title="Mark unread" disabled={busy || !targets.length} onClick={() => void apply(targets, { action: "unread" })}>
                        <Mail size={16} />
                      </button>
                      <label className="flex items-center gap-1 text-slate-500">
                        <FolderInput size={15} />
                        <select
                          aria-label={isGmail ? "Move to label" : "Move to folder"}
                          className="max-w-32 bg-transparent text-[11px]"
                          disabled={busy || !targets.length || !moveFolders.length || inTrash || inSpam || (isGmail && ["ALL", "ARCHIVE", "SENT", "STARRED"].includes(folder))}
                          value=""
                          onChange={(e) => {
                            if (e.target.value) void apply(targets, { action: "move", destination: e.target.value });
                          }}
                        >
                          <option value="">Move to</option>
                          {moveFolders.map((f) => (
                            <option key={f.id} value={f.path}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  )}
                  <div className="flex-1" />
                  <span className="text-[11px] text-slate-500">
                    {selected ? `${offset + Math.max(0, selectedIndex) + 1} of ${total}` : total ? `${offset + 1}–${offset + (isDraft ? drafts.length : messages.length)} of ${total}` : "0 messages"}
                  </span>
                  <button
                    aria-label="Previous"
                    className={control}
                    disabled={busy || reading || loading || (selected ? selectedIndex <= 0 : offset === 0)}
                    onClick={() => (selected ? void openMessage(messages[selectedIndex - 1]) : page(offset - PAGE))}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    aria-label="Next"
                    className={control}
                    disabled={busy || reading || loading || (selected ? selectedIndex < 0 || selectedIndex >= messages.length - 1 : !hasMore)}
                    onClick={() => (selected ? void openMessage(messages[selectedIndex + 1]) : page(offset + PAGE))}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
                <div className="flex min-h-0 min-w-0 flex-1">
                  <div className={`${selected || reading ? "hidden lg:flex" : "flex"} min-h-0 min-w-0 flex-1 flex-col lg:max-w-[46%] lg:border-e lg:border-slate-200`}>
                  <div className="min-h-0 flex-1 overflow-y-auto">
                    {!folderReady || loading ? (
                      <LoadingBlock />
                    ) : unsupported ? (
                      <p className="p-6 text-slate-500">This folder is not available on this account.</p>
                    ) : error ? (
                      <ErrorBlock message={error} onRetry={() => void load()} />
                    ) : isDraft ? (
                      drafts.length ? (
                        drafts.map((d) => (
                          <button
                            key={d.id}
                            className="flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2 text-start hover:bg-slate-50"
                            disabled={!!compose}
                            onClick={() =>
                              start({
                                draftId: d.id,
                                to: addressList(d.to),
                                cc: addressList(d.cc),
                                bcc: addressList(d.bcc),
                                subject: d.subject,
                                html: d.html,
                                text: d.text,
                                inReplyTo: d.inReplyTo,
                                references: d.references,
                                threadId: d.threadId,
                              })
                            }
                          >
                            <span className="w-20 text-red-600">Draft</span>
                            <span className="min-w-0 flex-1 truncate">
                              {d.subject || "(No subject)"} – {addressList(d.to)}
                            </span>
                            <span className="text-[10px] text-slate-500">{dateLabel(d.updatedAt)}</span>
                          </button>
                        ))
                      ) : (
                        <p className="p-6 text-slate-500">No saved drafts.</p>
                      )
                    ) : messages.length ? (
                      <ul aria-label="Messages">
                        {messages.map((m) => (
                          <li key={keyOf(m)} aria-current={selected && keyOf(selected) === keyOf(m) ? "true" : undefined} className={`flex min-h-10 items-center gap-2 border-b border-slate-100 px-3 hover:shadow-sm ${selected && keyOf(selected) === keyOf(m) ? "bg-forest-50" : m.read ? "bg-slate-50" : "bg-white font-semibold"}`}>
                            <input
                              type="checkbox"
                              aria-label={`Select ${m.subject}`}
                              checked={checked.has(keyOf(m))}
                              disabled={busy}
                              onChange={() =>
                                setChecked((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(keyOf(m))) next.delete(keyOf(m));
                                  else next.add(keyOf(m));
                                  return next;
                                })
                              }
                            />
                            <button className="shrink-0 p-1 text-slate-500" aria-label="Toggle star" disabled={busy} onClick={() => void apply([m], { action: m.starred ? "unstarred" : "starred" })}>
                              <Star size={15} className={m.starred ? "fill-amber-400 text-amber-500" : ""} />
                            </button>
                            <button
                              className="flex min-w-0 flex-1 flex-col items-start gap-0.5 py-1.5 text-start"
                              onClick={() => void openMessage(m)}
                              disabled={busy}
                            >
                              <span className="w-full truncate text-xs" title={addressList(m.from)}>
                                {addresses(m.from) || addressList(m.from) || "Unknown sender"}
                              </span>
                              <span className="min-w-0 max-w-full flex-1 truncate text-xs">
                                {unified && (
                                  <span className="me-1.5 inline-block max-w-32 truncate rounded bg-forest-50 px-1.5 align-middle text-[10px] font-medium text-forest-800" title={`Received by ${accountOf(m.accountId)?.emailAddress ?? m.accountId}`}>
                                    {accountOf(m.accountId)?.displayName || accountOf(m.accountId)?.emailAddress.split("@")[0] || "account"}
                                  </span>
                                )}
                                <span>{m.subject || "(No subject)"}</span>
                                {m.snippet && <span className="font-normal text-slate-500"> – {m.snippet}</span>}
                              </span>
                            </button>
                            {m.hasAttachments && <Paperclip size={13} className="shrink-0 text-slate-500" />}
                            <span className="w-16 shrink-0 text-end text-[10px] text-slate-500">{dateLabel(m.date)}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <div className="p-10 text-center text-slate-500">
                        <Inbox className="mx-auto mb-2" size={28} />
                        No messages match your search.
                      </div>
                    )}
                  </div>
                  </div>
                  <div aria-label="Message reader" className={`${selected || reading ? "flex" : "hidden lg:flex"} min-h-0 min-w-0 flex-1 flex-col overflow-y-auto`}>
                {reading ? (
                  <LoadingBlock />
                ) : selected ? (
                  <>
                    <div className="shrink-0 px-4 pt-4 sm:px-6">
                      <h2 className="wrap-break-word font-sans text-[15px] font-medium leading-5 text-slate-900 sm:ms-11">
                        {selected.subject || "(No subject)"}{" "}
                        <span className="ms-1 inline-block rounded bg-slate-100 px-1.5 py-0.5 align-middle font-sans text-[10px] text-slate-500">{folderLabel}</span>
                      </h2>
                      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 sm:flex-nowrap">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-forest-50 text-[11px] font-semibold text-forest-800">
                          {(addresses(selected.from) || "?").slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="wrap-break-word text-xs">
                            <strong>{addresses(selected.from) || "Unknown sender"}</strong> <span className="text-[11px] text-slate-500">&lt;{addressList(selected.from)}&gt;</span>
                          </p>
                          <button className="max-w-full wrap-break-word text-start text-[11px] text-slate-500 hover:underline" onClick={() => setDetails((v) => !v)} aria-expanded={details}>
                            To: {addressList(selected.to)} ▾
                          </button>
                          {details && (
                            <div className="mt-2 rounded-lg border p-2 text-[11px] text-slate-600">
                              From: {addressList(selected.from)}
                              <br />
                              To: {addressList(selected.to)}
                              <br />
                              CC: {addressList(selected.cc)}
                              <br />
                              Date: {new Date(selected.date).toLocaleString()}
                            </div>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-500">{dateLabel(selected.date)}</span>
                        <button
                          title="Star"
                          aria-label="Toggle star"
                          className={control}
                          disabled={busy}
                          onClick={() => void apply([selected], { action: selected.starred ? "unstarred" : "starred" })}
                        >
                          <Star size={16} className={selected.starred ? "fill-amber-400 text-amber-500" : ""} />
                        </button>
                        <button title="Reply" className={control} onClick={() => reply()}>
                          <Reply size={16} />
                        </button>
                      </div>
                    </div>
                    <EmailBody key={`${selected.accountId}:${selected.folder}:${selected.id}`} message={selected} />
                    {selected.attachments.filter((a) => !a.inline).length > 0 && (
                      <div className="max-h-36 shrink-0 overflow-auto border-t border-slate-100 px-4 py-2 sm:ps-17 sm:pe-6">
                        <p className="mb-2 text-[11px] font-semibold">
                          <Paperclip size={13} className="inline" /> Attachments
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {selected.attachments
                            .filter((a) => !a.inline)
                            .map((a, i) => (
                              <div key={`${a.id ?? a.filename}:${i}`} className="flex w-52 items-center gap-2 rounded-lg border border-slate-200 p-2">
                                <FileText size={21} className="shrink-0 text-forest-700" />
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-[11px] font-medium" title={a.filename}>
                                    {a.filename}
                                  </p>
                                  <p className="text-[10px] text-slate-500">{sizeLabel(a.size)}</p>
                                </div>
                                {/^image\/(png|jpeg|gif|webp)$/i.test(a.contentType) && (
                                  <button
                                    className="text-[10px] underline"
                                    disabled={busy}
                                    onClick={async () => {
                                      const current = readRequest.current;
                                      try {
                                        const url = await imageData(attachmentUrl(selected, a), undefined);
                                        if (current === readRequest.current) setPreview({ url, name: a.filename });
                                      } catch (e) {
                                        toast.error(errorText(e));
                                      }
                                    }}
                                  >
                                    View
                                  </button>
                                )}
                                <a href={attachmentUrl(selected, a)} title="Download" aria-label={`Download ${a.filename}`}>
                                  <Download size={15} />
                                </a>
                              </div>
                            ))}
                        </div>
                      </div>
                    )}
                    <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-t border-slate-100 px-4 py-1.5 sm:ps-17 sm:pe-6">
                      {[
                        { label: "Reply", icon: Reply, fn: () => reply() },
                        { label: "Reply all", icon: ReplyAll, fn: () => reply(true) },
                        { label: "Forward", icon: Forward, fn: forward },
                      ].map((a) => (
                        <button key={a.label} className={`${control} rounded-full border border-slate-300 px-3`} disabled={!!compose} onClick={a.fn}>
                          <a.icon size={15} />
                          {a.label}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="m-auto p-6 text-center text-slate-400">
                    <MailOpen size={28} className="mx-auto mb-2" />
                    Select a message to read
                  </div>
                )}
                  </div>
                </div>
              </section>
            </div>
          </div>
        </>
      )}
      <ConfirmDialog
        open={confirmFolderDelete}
        title={`Delete ${isGmail ? "label" : "folder"} "${folders.find((f) => f.id === renameId)?.name ?? ""}"?`}
        message={isGmail ? "The label is removed from all messages. The messages themselves are kept." : "The folder and every message inside it are deleted on the mail server. This cannot be undone."}
        confirmLabel="Delete"
        loading={busy}
        onCancel={() => {
          if (!busy) setConfirmFolderDelete(false);
        }}
        onConfirm={() => void deleteFolder()}
      />
      <ConfirmDialog
        open={!!confirm}
        title={confirm?.title ?? "Confirm"}
        message="The selected messages will be moved to Trash."
        confirmLabel="Move to Trash"
        loading={busy}
        onCancel={() => {
          if (!busy) setConfirm(null);
        }}
        onConfirm={() => {
          if (confirm) void apply(confirm.items, confirm.change);
        }}
      />
      {compose && (
        <EmailComposer
          accounts={connectedAccounts}
          initial={compose}
          onClose={() => {
            setCompose(null);
            if (isDraft) void load(true);
          }}
          onSent={() => {
            setCompose(null);
            void load(true);
          }}
        />
      )}
      {preview && (
        <div role="dialog" aria-modal="true" aria-label="Image attachment preview" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => setPreview(null)}>
          <div className="max-h-full max-w-full overflow-auto rounded-xl bg-white p-3" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between gap-4">
              <span>{preview.name}</span>
              <button className={control} onClick={() => setPreview(null)}>
                Close
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={preview.url} alt={preview.name} className="max-h-[75vh] max-w-[85vw] object-contain" />
          </div>
        </div>
      )}
    </div>
  );
}

/* Isolated email renderer: remote (tracking) images are BLOCKED by default; the viewer can load them explicitly. */
function EmailBody({ message }: { message: EmailMessage }) {
  const [remote, setRemote] = useState(false);
  const [plain, setPlain] = useState(false);
  const [result, setResult] = useState<{ body: string; remoteCount: number; failed: number } | null>(null);
  useEffect(() => {
    if (!message.html) return;
    const controller = new AbortController();
    let active = true;
    setResult(null);
    async function prepare() {
      const template = document.createElement("template");
      template.innerHTML = message.html;
      const sources = new Map<string, string>();
      const styles = new Map<string, string>();
      // Remove all fetching attributes before DOMPurify parses the markup.
      template.content.querySelectorAll("*").forEach((el) => {
        if (el.tagName.toLowerCase() === "img") {
          const id = String(sources.size);
          sources.set(id, el.getAttribute("src") || el.getAttribute("data-email-remote-src") || "");
          el.setAttribute("data-email-index", id);
        }
        for (const a of Array.from(el.attributes))
          if (
            ["src", "srcset", "href", "poster", "background", "data", "action", "formaction", "xlink:href"].includes(a.name.toLowerCase()) &&
            !(el.tagName.toLowerCase() === "a" && a.name === "href")
          )
            el.removeAttribute(a.name);
        const raw = el.getAttribute("style");
        if (raw) {
          const key = String(styles.size);
          styles.set(key, raw);
          el.setAttribute("data-email-style", key);
        }
        el.removeAttribute("style");
      });
      // Explicit tag/attribute allowlist; raw stylesheet, forms and scripts never survive.
      const fragment = DOMPurify.sanitize(template.innerHTML, {
        RETURN_DOM_FRAGMENT: true,
        ALLOWED_TAGS: [
          "a",
          "abbr",
          "b",
          "blockquote",
          "br",
          "caption",
          "code",
          "col",
          "colgroup",
          "dd",
          "div",
          "dl",
          "dt",
          "em",
          "h1",
          "h2",
          "h3",
          "h4",
          "h5",
          "h6",
          "hr",
          "i",
          "img",
          "li",
          "ol",
          "p",
          "pre",
          "s",
          "small",
          "span",
          "strike",
          "strong",
          "sub",
          "sup",
          "table",
          "tbody",
          "td",
          "tfoot",
          "th",
          "thead",
          "tr",
          "u",
          "ul",
        ],
        ALLOWED_ATTR: ["href", "alt", "title", "width", "height", "align", "valign", "colspan", "rowspan", "cellpadding", "cellspacing", "border", "span", "data-email-index", "data-email-style"],
        ALLOW_DATA_ATTR: false,
        ALLOW_UNKNOWN_PROTOCOLS: false,
      });
      const output = document.createElement("template");
      output.content.appendChild(fragment);
      output.content.querySelectorAll<HTMLElement>("[data-email-style]").forEach((el) => {
        const raw = styles.get(el.getAttribute("data-email-style") ?? "") ?? "";
        el.removeAttribute("data-email-style");
        const safe = safeVisualStyle(raw);
        if (safe) el.setAttribute("style", safe);
      });
      let remoteCount = 0,
        failed = 0,
        budget = 0;
      const cache = new Map<string, string>();
      for (const img of Array.from(output.content.querySelectorAll("img"))) {
        if (controller.signal.aborted) return;
        const src = (sources.get(img.getAttribute("data-email-index") ?? "") ?? "").trim();
        img.removeAttribute("data-email-index");
        let url = "",
          hidden = false;
        try {
          if (/^cid:/i.test(src)) {
            const cid = normalizeCid(src);
            const a = message.attachments.find((x) => x.contentId && normalizeCid(x.contentId) === cid);
            if (a && a.size <= 2097152) {
              url = cache.get(cid) || "";
              if (!url) {
                url = await imageData(attachmentUrl(message, a), controller.signal);
                budget += url.length;
                if (budget > 11000000) throw new Error("Image budget exceeded");
                cache.set(cid, url);
              }
            }
          } else if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(src) && src.length <= 2800000) {
            const bytes = Uint8Array.from(atob(src.slice(src.indexOf(",") + 1)), (c) => c.charCodeAt(0));
            url = encodeImage(bytes);
            budget += url.length;
            if (budget > 11000000) throw new Error("Image budget exceeded");
          } else {
            const parsed = new URL(src);
            if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
              remoteCount++;
              if (remote) url = parsed.href;
              else hidden = true;
            }
          }
        } catch {
          url = "";
        }
        if (!url) {
          if (!hidden) failed++;
          const placeholder = document.createElement("span");
          placeholder.textContent = `[${hidden ? "Image hidden" : "Image unavailable"}: ${img.getAttribute("alt") || "Email image"}]`;
          placeholder.className = "placeholder";
          img.replaceWith(placeholder);
        } else {
          img.setAttribute("src", url);
          img.setAttribute("referrerpolicy", "no-referrer");
          img.setAttribute("loading", "eager");
          if (!img.hasAttribute("decoding")) img.setAttribute("decoding", "async");
        }
      }
      output.content.querySelectorAll("a").forEach((a) => {
        if (!/^(https:\/\/|http:\/\/|mailto:|tel:)/i.test(a.getAttribute("href") ?? "")) a.removeAttribute("href");
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer nofollow");
      });
      if (active) setResult({ body: output.innerHTML, remoteCount, failed });
    }
    void prepare().catch(() => {
      if (active) setResult({ body: `<pre>${esc(message.text)}</pre>`, remoteCount: 0, failed: 0 });
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [message.html, message.text, message.accountId, message.id, message.folder, message.attachments, remote, message]);
  if (!message.html) return <div className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap wrap-break-word px-4 py-3 text-xs leading-5 sm:ps-17 sm:pe-6">{message.text || "No message body."}</div>;
  if (!result)
    return (
      <div className="min-h-0 flex-1 p-4">
        <LoadingBlock />
      </div>
    );
  const policy = `default-src 'none'; img-src data: ${remote ? "https:" : ""}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
  const doc = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>html,body{margin:0;background:white;color:#202124;font:12px/1.6 Arial,sans-serif;overflow-wrap:anywhere}body{padding:12px 0;box-sizing:border-box}img{max-width:100%;height:auto;vertical-align:middle}table{max-width:100%;border-collapse:collapse}pre{white-space:pre-wrap}a{color:#1558ad}blockquote{border-left:2px solid #ddd;padding-left:10px}.placeholder{font-size:11px;color:#64748b;background:#f1f5f9;padding:4px 6px;display:inline-block}</style></head><body>${result.body}</body></html>`;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-1 text-[11px] text-slate-500 sm:ps-17 sm:pe-6">
        {result.remoteCount > 0 && (
          <button
            className={control}
            onClick={() => {
              setResult(null);
              setRemote((v) => !v);
            }}
          >
            {remote ? "Hide external images" : "Display external images"}
          </button>
        )}
        {result.remoteCount > 0 && !remote && <span>External images can track opens.</span>}
        {result.failed > 0 && <span>{result.failed} unavailable images</span>}
        <div className="flex-1" />
        <button className={control} onClick={() => setPlain((v) => !v)}>
          {plain ? "View HTML" : "Plain text"}
        </button>
      </div>
      {plain ? (
        <div className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap wrap-break-word px-4 py-3 text-xs leading-5 sm:ps-17 sm:pe-6">{message.text || "No plain text available."}</div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col px-4 sm:ps-17 sm:pe-6">
          <iframe title="Email body" sandbox="allow-popups" referrerPolicy="no-referrer" srcDoc={doc} className="min-h-0 w-full flex-1 border-0" />
        </div>
      )}
    </div>
  );
}
function safeVisualStyle(raw: string) {
  const allowed = new Set([
    "color",
    "background-color",
    "font-size",
    "font-weight",
    "font-style",
    "font-family",
    "line-height",
    "text-align",
    "text-decoration",
    "vertical-align",
    "width",
    "max-width",
    "height",
    "max-height",
    "padding",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "margin",
    "margin-top",
    "margin-right",
    "margin-bottom",
    "margin-left",
    "border",
    "border-width",
    "border-style",
    "border-color",
    "border-collapse",
    "border-radius",
  ]);
  return raw
    .split(";")
    .flatMap((rule) => {
      const colon = rule.indexOf(":");
      if (colon < 0) return [];
      const key = rule.slice(0, colon).trim().toLowerCase();
      const value = rule.slice(colon + 1).trim();
      return allowed.has(key) && value.length < 200 && /^[a-z0-9 #.,%()'"+\-]+$/i.test(value) && !/(?:url|image|expression|var|attr)\s*\(/i.test(value) ? [`${key}:${value}`] : [];
    })
    .join(";");
}
function normalizeCid(s: string) {
  try {
    s = decodeURIComponent(s);
  } catch {}
  return s.replace(/^cid:/i, "").replace(/^<|>$/g, "").trim();
}
function encodeImage(bytes: Uint8Array) {
  const h = String.fromCharCode(...bytes.slice(0, 12));
  const mime =
    bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)
      ? "image/png"
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        ? "image/jpeg"
        : h.startsWith("GIF87a") || h.startsWith("GIF89a")
          ? "image/gif"
          : h.startsWith("RIFF") && h.slice(8, 12) === "WEBP"
            ? "image/webp"
            : "";
  if (!mime || bytes.length > 2097152) throw new Error("Unsupported or oversized image");
  let data = "";
  for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return `data:${mime};base64,${btoa(data)}`;
}
async function imageData(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store", redirect: "error", signal });
  if (!response.ok || !response.body) throw new Error("Image unavailable");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 2097152) {
        await reader.cancel();
        throw new Error("Image exceeds 2 MB limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return encodeImage(bytes);
}
