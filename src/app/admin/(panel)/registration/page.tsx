"use client";

import { SettingsForm } from "@/components/admin/SettingsForm";

export default function RegistrationPage() {
  return (
    <SettingsForm
      title="Company Registration"
      description="Company registration certificate image and text. To show it on the homepage, add a 'Company registration' section in Admin → Homepage and move it where you want."
      endpoint="/admin/site-settings"
      permission="settings:update"
      sections={[
        {
          title: "Certificate",
          columns: 2,
          fields: [
            {
              name: "registration",
              label: "Registration section",
              type: "group",
              span: 2,
              fields: [
                { name: "enabled", label: "Show on homepage", type: "switch", defaultValue: false, span: 2 },
                { name: "title", label: "Title", type: "text", placeholder: "Registered company" },
                { name: "registrationNumber", label: "Registration number", type: "text", placeholder: "PV 00000000" },
                { name: "text", label: "Text", type: "textarea", span: 2 },
                { name: "certificate", label: "Certificate image", type: "media", accept: "image", folder: "branding", span: 2 },
              ],
            },
          ],
        },
      ]}
    />
  );
}
