"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { AdminApiError, api, errorMessage } from "@/lib/admin/api";
import { FormReadOnly } from "./access";
import { useUnsavedChanges } from "./useUnsavedChanges";
import { Button, Card } from "../ui";
import { FormField } from "./FormFields";
import { allFields, fromFormValues, toFormValues } from "./values";
import type { FormSection } from "./types";

interface Props {
  sections: FormSection[];
  initial?: Record<string, unknown>;
  onSubmit: (payload: Record<string, unknown>) => Promise<unknown>;
  submitLabel?: string;
  readOnly?: boolean;
  aside?: ReactNode;
  extraActions?: ReactNode;
  onDirtyChange?: (dirty: boolean) => void;
  autosave?: { endpoint: string; baseVersion: number };
  tabbed?: boolean;
  liveTourPrice?: boolean;
  sectionContent?: Record<string, ReactNode>;
}

/**
 * Generic CMS editor: renders configured sections/fields with react-hook-form,
 * converts values to an API payload and maps server-side (Zod) validation errors back onto fields.
 */
export function EntityForm({ sections, initial, onSubmit, submitLabel = "Save", readOnly, aside, extraActions, onDirtyChange, autosave, tabbed, liveTourPrice, sectionContent }: Props) {
  const fields = useMemo(() => allFields(sections), [sections]);
  const defaults = useMemo(() => toFormValues(fields, initial ?? {}), [fields, initial]);
  const methods = useForm({ defaultValues: defaults });
  const { handleSubmit, reset, setError, formState } = methods;
  const [tab, setTab] = useState(sections[0]?.title);
  const [draft, setDraft] = useState<{ payload: Record<string, unknown>; baseVersion: number; updatedAt: string } | null>(null);
  const [autosaveMessage, setAutosaveMessage] = useState("");
  const priceRows = useWatch({ control: methods.control, name: "groupPrices" }) as { price?: number }[] | undefined;
  const basePrice = useWatch({ control: methods.control, name: "price" });
  const currency = useWatch({ control: methods.control, name: "currency" });
  useUnsavedChanges(!!autosave && formState.isDirty && !formState.isSubmitting);
  const autosaveEndpoint = autosave?.endpoint;
  const baseVersion = autosave?.baseVersion ?? 0;
  useEffect(() => {
    if (!autosaveEndpoint || readOnly) return;
    let active = true;
    void api.get<{ payload: Record<string, unknown>; baseVersion: number; updatedAt: string } | null>(autosaveEndpoint).then(result => { if (active) setDraft(result.data); }).catch(() => undefined);
    return () => { active = false; };
  }, [autosaveEndpoint, readOnly]);
  useEffect(() => {
    if (!autosaveEndpoint || readOnly) return;
    const timer = setInterval(() => {
      if (!methods.formState.isDirty || methods.formState.isSubmitting) return;
      void api.put(autosaveEndpoint, { payload: fromFormValues(fields, methods.getValues()), baseVersion }).then(() => setAutosaveMessage("Draft autosaved. Publish or save changes when ready.")).catch(error => setAutosaveMessage(`Autosave failed: ${errorMessage(error)}`));
    }, 30000);
    return () => clearInterval(timer);
  }, [autosaveEndpoint, baseVersion, fields, methods, readOnly]);
  useEffect(() => { onDirtyChange?.(formState.isDirty); }, [formState.isDirty, onDirtyChange]);

  useEffect(() => {
    reset(defaults);
  }, [defaults, reset]);

  const submit = handleSubmit(
    async (values) => {
      try {
        await onSubmit(fromFormValues(fields, values));
        reset(values);
        if (autosaveEndpoint) { await api.del(autosaveEndpoint).catch(() => undefined); setDraft(null); setAutosaveMessage(""); }
      } catch (err) {
        if (err instanceof AdminApiError && err.errors.length) {
          for (const e of err.errors) if (e.path) setError(e.path as never, { message: e.message });
        }
        toast.error(errorMessage(err));
      }
    },
    () => toast.error("Please fix the highlighted fields"),
  );

  return (
    <FormProvider {...methods}><FormReadOnly.Provider value={!!readOnly}>
      <form onSubmit={submit} className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_320px]" noValidate>
        <div className="min-w-0 space-y-6">
          {draft && <div className="rounded-lg border border-amber-300 p-4 text-sm"><p>Recoverable draft saved {new Date(draft.updatedAt).toLocaleString()}.</p>{draft.baseVersion !== baseVersion && <p>The published record changed since this draft. Review carefully before saving.</p>}<Button variant="outline" onClick={() => { reset(toFormValues(fields, draft.payload), { keepDefaultValues: true }); setDraft(null); }}>Recover draft</Button><Button variant="ghost" onClick={() => { if (autosaveEndpoint) void api.del(autosaveEndpoint); setDraft(null); }}>Discard draft</Button></div>}
          {tabbed && <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3" role="tablist" aria-label="Editor sections">{sections.map(section => <button key={section.title} type="button" role="tab" aria-selected={tab === section.title} onClick={() => setTab(section.title)} className={`min-h-11 rounded-lg px-4 py-2 text-sm ${tab === section.title ? "bg-forest-700 text-white" : "bg-slate-100 text-slate-700"}`}>{section.title}</button>)}</div>}
          {sections.map((section) => (
            <div key={section.title} hidden={tabbed && tab !== section.title}><Card title={section.title}>
              {section.description && <p className="-mt-1 mb-4 text-sm text-slate-500">{section.description}</p>}
              <fieldset disabled={readOnly} className={section.columns === 1 ? "grid gap-4" : "grid gap-4 sm:grid-cols-2"}>
                {section.fields.map((f) => (
                  <FormField key={f.name} field={f} path={f.name} />
                ))}
              </fieldset>
              {sectionContent?.[section.title]}
            </Card></div>
          ))}
        </div>
        <div className="space-y-4 xl:sticky xl:top-20 xl:self-start">
          {!readOnly && (
            <Card>
              <div className="flex flex-col gap-2">
                <Button type="submit" loading={formState.isSubmitting} data-testid="save-button">
                  {submitLabel}
                </Button>
                {extraActions}
                {formState.isDirty && <p className="text-center text-xs text-amber-600">Unsaved changes</p>}
              </div>
            </Card>
          )}
          {aside}
          {liveTourPrice && <Card title="Live from price"><p className="text-2xl font-semibold">{String(currency || "USD")} {Math.min(...[Number(basePrice), ...(priceRows ?? []).map(row => Number(row.price))].filter(value => Number.isFinite(value) && value > 0)).toLocaleString()}</p><p className="mt-2 text-xs text-slate-500">Lowest base or group price, before date-specific seasonal adjustments.</p></Card>}
          {autosaveMessage && <p role="status" className="text-sm text-slate-500">{autosaveMessage}</p>}
        </div>
      </form>
    </FormReadOnly.Provider></FormProvider>
  );
}
