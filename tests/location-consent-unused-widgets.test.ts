import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Higiene de fonte: widgets sem chamadores não têm comportamento de tela para exercitar.
test("P742 a vista não conserva os dois widgets antigos sem uso", () => {
  const source = readFileSync(new URL("../mobile/flutter_app/lib/features/location/ui/location_consent_view.dart", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bclass LocationConsentPermitButton\b/);
  assert.doesNotMatch(source, /\bclass LocationConsentDeclineButton\b/);
});
