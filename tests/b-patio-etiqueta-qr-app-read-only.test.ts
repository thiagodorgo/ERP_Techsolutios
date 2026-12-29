import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("Etiqueta QR: o app não usa a rota web de emissão", () => {
  const mobileLib = fileURLToPath(new URL("../mobile/flutter_app/lib/", import.meta.url));
  const emitters = readdirSync(mobileLib, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".dart"))
    .filter((path) => readFileSync(join(mobileLib, path), "utf8").includes("/qr-label"));

  assert.deepEqual(emitters, []);
});
