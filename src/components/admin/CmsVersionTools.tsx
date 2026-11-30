"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, errorMessage } from "@/lib/admin/api";
import { useAuth } from "@/lib/admin/auth";
import { toast } from "sonner";
import { Button, Modal, ConfirmDialog } from "./ui";
interface Revision { _id: string; version: number; snapshot: Record<string, unknown>; createdAt: string; reason: string; }
export function CmsVersionTools({ module, id, current, onRestore }: { module: string; id: string; current: Record<string, unknown>; onRestore: () => unknown }) {
  const { can } = useAuth();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Revision | null>(null);
  const [confirm, setConfirm] = useState(false);
  const query = useQuery({ queryKey: ["revisions", module, id], enabled: open, queryFn: () => api.get<Revision[]>(`/admin/cms/${module}/${id}/revisions`) });
  return <div className="my-4 flex flex-wrap gap-3"><Button variant="outline" onClick={async () => { try { const result = await api.post<{ token: string }>(`/admin/cms/${module}/${id}/preview`, {}); window.open(`/en/preview-content/${module}/${id}?token=${encodeURIComponent(result.data.token)}`, "_blank", "noopener,noreferrer"); } catch (error) { toast.error(errorMessage(error)); } }}>Preview on site</Button><Button variant="outline" onClick={() => setOpen(true)}>Revision history</Button><a className="inline-flex items-center px-3 text-sm text-forest-700 underline" href={`/admin/trash?module=${module}`}>Module Trash</a>
    <Modal open={open} onClose={() => setOpen(false)} title="Revision history - last 20" wide><div className="space-y-4">{query.error && <p role="alert">{errorMessage(query.error)}</p>}{query.data?.data.map(row => <Button variant="outline" key={row._id} onClick={() => setSelected(row)}>Version {row.version} - {new Date(row.createdAt).toLocaleString()} - {row.reason}</Button>)}{query.data?.data.length === 0 && <p>No revisions yet. The next save records a version.</p>}{selected && <><h3 className="font-semibold">Version {selected.version} compared with current content</h3>{Object.keys({ ...selected.snapshot, ...current }).filter(key => !["_id", "__v", "createdAt", "updatedAt", "contentVersion", "createdBy", "updatedBy"].includes(key) && JSON.stringify(selected.snapshot[key]) !== JSON.stringify(current[key])).map(key => <div key={key}><strong>{key}</strong><pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words bg-red-50 p-3 text-xs">Version: {JSON.stringify(selected.snapshot[key], null, 2)}</pre><pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words bg-slate-50 p-3 text-xs">Current: {JSON.stringify(current[key], null, 2)}</pre></div>)}{can(`${module}:update`) && <Button onClick={() => setConfirm(true)}>Restore this version as draft</Button>}</>}</div></Modal>
    <ConfirmDialog open={confirm} title="Restore revision?" message="The selected version becomes a draft. The current saved version remains in revision history." onCancel={() => setConfirm(false)} onConfirm={async () => { if (!selected) return; try { await api.post(`/admin/cms/${module}/${id}/revisions/${selected._id}/restore`, {}); setConfirm(false); setOpen(false); onRestore(); toast.success("Revision restored as draft"); } catch (error) { toast.error(errorMessage(error)); } }} />
  </div>;
}
