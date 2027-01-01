#!/usr/bin/env node
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function endpoint(api, batch, rollback, readPackage = false) {
  const base = new URL(api);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname);
  if (base.username || base.password || base.search || base.hash ||
      (base.protocol !== "https:" && (base.protocol !== "http:" || !local))) {
    throw new Error("invalid_api_origin");
  }
  const action = readPackage ? "" : "/execute-before-open";
  return new URL(`/api/v1/legacy-import/batches/${batch}/rollback/${rollback}${action}`, base);
}

async function main() {
  const { values } = parseArgs({
    options: {
      tenant: { type: "string" },
      batch: { type: "string" },
      rollback: { type: "string" },
      reason: { type: "string" },
      api: { type: "string" },
      execute: { type: "boolean" },
      package: { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
  });
  const { tenant, batch, rollback, reason, api, execute } = values;
  const readPackage = values.package === true;
  const note = reason?.trim();
  if (![tenant, batch, rollback].every((id) => typeof id === "string" && uuid.test(id)) ||
      (!readPackage && (!note || note.length > 500 || /[\u0000-\u001f\u007f]/.test(note))) ||
      (execute && (values["dry-run"] || readPackage))) {
    throw new Error("invalid_target");
  }

  const [organization, batchId, rollbackId] = [tenant, batch, rollback].map((id) => id.toLowerCase());
  const targetRef = createHash("sha256").update([organization, batchId, rollbackId].join(":")).digest("hex").slice(0, 12);
  if (execute || (readPackage && !values["dry-run"])) {
    const session = process.env.LEGACY_ROLLBACK_SESSION;
    if (!api || !session || !/^[A-Za-z0-9._~-]+$/.test(session)) {
      throw new Error("authenticated_api_required");
    }
    const response = await fetch(endpoint(api, batchId, rollbackId, readPackage), {
      method: readPackage ? "GET" : "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: {
        authorization: `Bearer ${session}`,
        "content-type": "application/json",
        "x-screen-organization": organization,
      },
      body: readPackage ? undefined : JSON.stringify({
        reasonCode: "legacy_rollback_executed",
        reasonNote: note,
        clientActionId: `${rollbackId}:execute:PREOPEN_EXECUTED`,
      }),
    });
    if (response.status !== 200) {
      console.error(`A API recusou a volta (HTTP ${response.status}).`);
      return 1;
    }
    const receipt = await response.json().catch(() => null);
    if (readPackage) {
      const packet = receipt?.data?.reentryPackage;
      if (packet?.version !== "legacy_rollback_reentry@1") {
        console.error("A captura ainda não disponibilizou um pacote de reentrada.");
        return 1;
      }
      console.log(JSON.stringify(packet));
      return 0;
    }
    if (receipt?.data?.status !== "executed") {
      console.error("A API não confirmou a execução. Consulte o estado da volta.");
      return 1;
    }
  }

  console.log(JSON.stringify({ dry_run: !execute, batch: batchId, rollback: rollbackId, target_ref: targetRef }));
  return 0;
}

try {
  process.exitCode = await main();
} catch {
  console.error("Informe organização, lote, volta e motivo válidos. Para executar, informe a API e uma sessão autorizada.");
  process.exitCode = 2;
}