import { createLogger } from "./infra/logging/logger.js";

import { composeRuntimeApps } from "./runtime-apps.js";
import { env } from "./config/env.js";
import { assertRuntimeDatabaseRoleIfEnforced } from "./database/runtime-role.bootstrap.js";
import { assertDatabaseSessionTimezoneUtc } from "./database/session-timezone.bootstrap.js";
import { startJobWorkerIfEnabled } from "./infra/jobs/job-worker.bootstrap.js";
import { resolveNationalNfseProductionChannel } from "./modules/fiscal/providers/national/national-nfse.channel.js";
import { startTraccarIngestListenerIfEnabled } from "./integrations/traccar/traccar-ingest.bootstrap.js";
import { createCoreSaasService } from "./modules/core-saas/index.js";
import { readCreationRequirements } from "./modules/creation-requirements/creation-requirements.js";

const logger = createLogger();

// Ω6R-DIN-006 — o bootstrap do worker de jobs mora em `src/infra/jobs/job-worker.bootstrap.ts`.
// Aqui ele era inalcançável por teste (função não exportada num módulo que executa `main()` ao ser
// importado). Os imports dinâmicos continuam lá dentro: quem importa `app.ts` não puxa o worker.

async function main(): Promise<void> {
  readCreationRequirements();
  await assertRuntimeDatabaseRoleIfEnforced({ logger });
  await assertDatabaseSessionTimezoneUtc({ logger });
  const coreSaasRuntime = await createCoreSaasService();
  const { fiscalDocumentService } = await startJobWorkerIfEnabled({
    logger,
    // B-NFSE-NACIONAL (CA-05/CA-Y5-NAC-5) — composição de produção: a fábrica é INERTE enquanto não
    // houver certificado, signer e identidade fiscal aprovada (sem chamada externa, sem job nacional).
    resolveNationalNfseChannel: resolveNationalNfseProductionChannel,
  });
  const { app, portalApp } = composeRuntimeApps(coreSaasRuntime, {
    resolveFiscalDocumentService: fiscalDocumentService ? async () => fiscalDocumentService : undefined,
  });

  app.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        env: env.NODE_ENV,
        coreSaasPersistence: env.CORE_SAAS_PERSISTENCE,
        jobsWorkerEnabled: env.JOBS_WORKER_ENABLED,
      },
      "ERP Techsolutions API listening",
    );
  });

  // Ω5P PR-16 (D-Ω5P-PORTAL-01) — sobe TAMBÉM o portal PÚBLICO num app/porta SEPARADOS (aditivo; não quebra o
  // core na :3000). Deployável como container próprio. O binding de tenant vem de PORTAL_TENANT_ID (ausente em dev
  // = o app sobe, mas as consultas falham fechado — sem vazar). Superfície isolada: nenhum middleware de auth do ERP.
  portalApp.listen(env.PORTAL_PORT, () => {
    logger.info(
      { port: env.PORTAL_PORT, env: env.NODE_ENV, tenantBound: env.PORTAL_TENANT_ID !== "" },
      "ERP Techsolutions owner-portal (public BFF) listening",
    );
  });

  // B-TRC-01 — ingestão do Traccar num listener PRÓPRIO (porta e endereço privados, desligado por padrão; nada em
  // src/app.ts). A falha do listen dela não derruba a API pública: o bootstrap devolve `bind_failed` e loga só
  // código, host e porta.
  await startTraccarIngestListenerIfEnabled({ logger });
}

main().catch((error) => {
  logger.error({ error }, "Failed to start ERP Techsolutions API");
  process.exitCode = 1;
});
