"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/admin/api";
import { useAuth } from "@/lib/admin/auth";
import { Button, Card, ConfirmDialog, Modal } from "./ui";
interface Revision { _id: string; version: number; snapshot: Record<string, unknown>; createdAt: string; reason?: string; }
export const CMS_MODULES = ["tours", "destinations", "excursions", "vehicles", "blog", "pages", "faqs", "reviews"];
export function CmsTools({ module, id, current, onRestore }: { module: string; id: string; current: Record<string, unknown>; onRestore: () => unknown }) {
  const { can } = useAuth();
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState<Revision | null>(null);
  const [restore, setRestore] = useState(false);
  const [busy, setBusy] = useState(false);
  const history = useQuery({ queryKey: ["content-revisions", module, id], queryFn: () => api.get<Revision[]>(`/admin/cms/${module}/${id}/revisions`), enabled: open });
  return <div className="my-4 flex flex-wrap gap-3">
    <Button variant="outline" onClick={async () => { try { const result = await api.post<{ token: string }>(`/admin/cms/${module}/${id}/preview`, {}); window.open(`/en/preview-content/${module}/${id}?token=${encodeURIComponent(result.data.token)}`, "_blank", "noopener,noreferrer"); } catch (error) { toast.error(errorMessage(error)); } }}>Preview on site</Button>
    <Button variant="outline" onClick={() => setOpen(true)}>Revision history</Button>
    <a href={`/admin/trash?module=${module}`} className="inline-flex min-h-11 items-center px-3 text-sm text-forest-700 underline">Module Trash</a>
    <Modal open={open} onClose={() => setOpen(false)} title="Revision history (last 20)" wide><div className="space-y-3">{history.isLoading && <p>Loading versions...</p>}{history.error && <p role="alert">{errorMessage(history.error)}</p>}{history.data?.data.map(item => <Button variant="outline" key={item._id} onClick={() => setRevision(item)}>Version {item.version} - {new Date(item.createdAt).toLocaleString()} - {item.reason}</Button>)}{history.data?.data.length === 0 && <p>No revisions yet. The next save records a version.</p>}
      {revision && <Card title={`Changes from version ${revision.version} to current`}><div className="space-y-4">{Object.keys({ ...revision.snapshot, ...current }).filter(key => !["_id", "__v", "createdAt", "updatedAt", "contentVersion", "createdBy", "updatedBy"].includes(key) && JSON.stringify(current[key]) !== JSON.stringify(revision.snapshot[key])).map(key => <div key={key}><strong>{key}</strong><pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words bg-red-50 p-3 text-xs">Before: {JSON.stringify(revision.snapshot[key], null, 2)}</pre><pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words bg-emerald-50 p-3 text-xs">Now: {JSON.stringify(current[key], null, 2)}</pre></div>)}</div>{can(`${module}:update`) && <Button className="mt-4" onClick={() => setRestore(true)}>Restore this version as draft</Button>}</Card>}
    </div></Modal>
    <ConfirmDialog open={restore} onCancel={() => setRestore(false)} title="Restore revision as draft?" message="Current content remains in revision history. Review the restored draft before publishing." loading={busy} onConfirm={async () => { if (!revision) return; setBusy(true); try { await api.post(`/admin/cms/${module}/${id}/revisions/${revision._id}/restore`, {}); setRestore(false); setOpen(false); onRestore(); toast.success("Version restored as draft"); } catch (error) { toast.error(errorMessage(error)); } finally { setBusy(false); } }} />
  </div>;
}
