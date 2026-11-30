"use client";
import { useState } from "react";
import { useAuth } from "@/lib/admin/auth";
import { api, errorMessage } from "@/lib/admin/api";
import { toast } from "sonner";
import { Button, Card, ConfirmDialog, Input, Label, Select, Textarea } from "./ui";
interface Payment { key: string; amount: number; kind?: string; originalKey?: string; reason?: string; }
export function PaymentCorrections({ id, currency, payments, onSaved }: { id: string; currency: string; payments: Payment[]; onSaved: () => Promise<unknown> }) {
  const { user, can } = useAuth();
  const [originalKey, setOriginalKey] = useState("");
  const [kind, setKind] = useState<"refund" | "void">("refund");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());
  if (!can("bookings:update") || !["Super Admin", "Admin"].includes(user?.role?.name ?? "")) return null;
  const original = payments.find(row => row.key === originalKey);
  const available = original ? Math.round((original.amount + payments.filter(row => row.originalKey === originalKey).reduce((sum, row) => sum + row.amount, 0)) * 100) / 100 : 0;
  return <Card title="Refund or void a recorded payment"><p className="mb-4 text-sm text-slate-500">Records an accounting correction. Process any actual bank/card refund separately. Original payment entries are retained.</p><div className="grid gap-4 sm:grid-cols-2"><div><Label htmlFor="correct-payment">Original payment</Label><Select id="correct-payment" value={originalKey} onChange={event => setOriginalKey(event.target.value)}><option value="">Select payment</option>{payments.filter(row => row.amount > 0 && (!row.kind || row.kind === "payment")).map(row => <option value={row.key} key={row.key}>{currency} {row.amount.toFixed(2)} - {row.key.slice(0, 8)}</option>)}</Select></div><div><Label htmlFor="correct-kind">Action</Label><Select id="correct-kind" value={kind} onChange={event => setKind(event.target.value as "refund" | "void")}><option value="refund">Refund</option><option value="void">Void entire original payment</option></Select></div>{kind === "refund" && <div><Label htmlFor="correct-amount">Refund amount</Label><Input id="correct-amount" type="number" min="0.01" step="0.01" max={available} value={amount} onChange={event => setAmount(event.target.value)} /></div>}<div><Label htmlFor="correct-reason">Reason (required)</Label><Textarea id="correct-reason" maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></div></div><p className="my-3 text-sm">Remaining amount: {currency} {available.toFixed(2)}</p><Button variant="outline" disabled={!original || reason.trim().length < 3 || available <= 0 || (kind === "refund" && (!(Number(amount) > 0) || Number(amount) > available)) || (kind === "void" && available !== original?.amount)} onClick={() => setConfirm(true)}>Review {kind}</Button><ConfirmDialog open={confirm} title={`Confirm ${kind}`} message={`${kind === "void" ? available : Number(amount)} ${currency}. Reason: ${reason}. This appends a permanent audit entry.`} onCancel={() => setConfirm(false)} loading={busy} onConfirm={async () => { setBusy(true); try { await api.post(`/admin/bookings/${id}/payment-corrections`, { key, originalKey, kind, ...(kind === "refund" ? { amount: Number(amount) } : {}), reason }); setKey(crypto.randomUUID()); setConfirm(false); setReason(""); setAmount(""); await onSaved(); toast.success("Payment correction recorded"); } catch (error) { toast.error(errorMessage(error)); } finally { setBusy(false); } }} /></Card>;
}
