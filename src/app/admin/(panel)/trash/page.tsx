"use client";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/admin/api";
import { useAuth } from "@/lib/admin/auth";
import { Button, Card, ConfirmDialog, ErrorBlock, LoadingBlock, PageHeader, Select } from "@/components/admin/ui";
import { CMS_MODULES } from "@/components/admin/CmsTools";
interface Trashed { _id: string; module: string; label: string; deletedAt: string; }
function Trash() {
  const params = useSearchParams();
  const { can, user } = useAuth();
  const [module, setModule] = useState(params.get("module") ?? "");
  const [remove, setRemove] = useState<Trashed | null>(null);
  const [busy, setBusy] = useState(false);
  const query = useQuery({ queryKey: ["cms-trash"], queryFn: () => api.get<Trashed[]>("/admin/cms/trash") });
  if (query.isLoading) return <LoadingBlock />;
  if (query.error) return <ErrorBlock message={errorMessage(query.error)} onRetry={() => query.refetch()} />;
  const rows = (query.data?.data ?? []).filter(row => !module || row.module === module);
  return <div className="space-y-5"><PageHeader title="Trash" description="Restore content as a draft, or permanently delete it. Trash is automatically emptied after the configured retention period (default 30 days)." /><Select aria-label="Trash module" value={module} onChange={event => setModule(event.target.value)}><option value="">All modules</option>{CMS_MODULES.map(key => <option key={key}>{key}</option>)}</Select>{rows.length === 0 && <Card>No trashed content in this module.</Card>}{rows.map(row => <Card key={`${row.module}-${row._id}`}><div className="flex flex-wrap items-center justify-between gap-3"><div><strong>{row.label}</strong><p className="text-xs text-slate-500">{row.module} - Trashed {new Date(row.deletedAt).toLocaleDateString()}</p></div><div className="flex gap-2">{can(`${row.module}:delete`) && <Button variant="outline" onClick={async () => { try { await api.post(`/admin/cms/${row.module}/${row._id}/restore`, {}); await query.refetch(); toast.success("Restored as draft"); } catch (error) { toast.error(errorMessage(error)); } }}>Restore</Button>}{user?.role?.name === "Super Admin" && can(`${row.module}:delete`) && <Button variant="danger" onClick={() => setRemove(row)}>Delete permanently</Button>}</div></div></Card>)}<ConfirmDialog open={!!remove} title="Permanently delete content?" message="This removes the record and its revisions. This cannot be undone." onCancel={() => setRemove(null)} loading={busy} onConfirm={async () => { if (!remove) return; setBusy(true); try { await api.del(`/admin/cms/${remove.module}/${remove._id}/permanent`); setRemove(null); await query.refetch(); } catch (error) { toast.error(errorMessage(error)); } finally { setBusy(false); } }} /></div>;
}
export default function TrashPage() { return <Suspense><Trash /></Suspense>; }
