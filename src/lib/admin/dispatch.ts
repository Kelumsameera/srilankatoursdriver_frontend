import { AdminApiError, api } from "./api";
export async function patchBookingWithOverride(id: string, payload: Record<string, unknown>) {
  try { return await api.patch(`/admin/bookings/${id}`, payload); }
  catch (error) {
    if (!(error instanceof AdminApiError) || error.status !== 409 || !error.message.includes("Dispatch override confirmation required")) throw error;
    if (!window.confirm(`${error.message}\n\nConfirm this scheduling conflict override? Your confirmation will be logged.`)) throw new Error("Dispatch change cancelled. No changes saved.");
    return api.patch(`/admin/bookings/${id}`, { ...payload, dispatchOverride: true });
  }
}
