import { Suspense } from "react";
import { EmailSettings } from "@/components/admin/EmailSettings";

export default function EmailSettingsPage() {
  return (
    <Suspense fallback={null}>
      <EmailSettings />
    </Suspense>
  );
}
