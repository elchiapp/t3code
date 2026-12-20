import { createFileRoute } from "@tanstack/react-router";

import { AttestationSettings } from "../components/settings/AttestationSettings";

function SettingsAttestationRoute() {
  return <AttestationSettings />;
}

export const Route = createFileRoute("/_chat/settings/attestation")({
  component: SettingsAttestationRoute,
});
