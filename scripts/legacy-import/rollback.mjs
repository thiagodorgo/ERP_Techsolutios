#!/usr/bin/env node
// Operador da volta antes da abertura (F1). Fail-closed: nunca executa efeito
// de produção a partir daqui; apenas valida o alvo (organização + lote + volta +
// motivo) e imprime o passo. A execução real é a rota
// POST /api/v1/legacy-import/batches/:batchId/rollback/:rollbackId/execute-before-open,
// atendida pelo servidor com a alçada e a transação atômica.

import { createHash } from "node:crypto";

const argv = process.argv.slice(2);
function flag(name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

const tenant = flag("--tenant");
const batch = flag("--batch");
const rollback = flag("--rollback");
const reason = flag("--reason");

const UUID = /^[a-f0-9-]{36}$/i;
const REF = /^[a-zA-Z0-9_-]{1,120}$/;

function fail(message) {
  console.error(`rollback: ${message}`);
  process.exit(2);
}

if (!tenant || !UUID.test(tenant)) fail("--tenant é obrigatório (UUID da organização, alvo estrito)");
if (!batch || !UUID.test(batch)) fail("--batch é obrigatório (UUID do lote)");
if (!rollback || !REF.test(rollback)) fail("--rollback é obrigatório (referência da volta)");
if (!reason || reason.trim().length === 0 || reason.trim().length > 500) fail("--reason é obrigatório (motivo auditável, até 500 caracteres)");

const digest = createHash("sha256").update([tenant, batch, rollback].join(":")).digest("hex").slice(0, 12);

console.log(JSON.stringify({
  dry_run: true,
  organization: tenant,
  batch,
  rollback,
  reason: reason.trim(),
  target_ref: digest,
  action: "não executado aqui: use a rota POST execute-before-open no servidor",
}, null, 2));