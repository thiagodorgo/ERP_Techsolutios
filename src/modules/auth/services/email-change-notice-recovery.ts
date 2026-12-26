import type { PrismaClient } from "@prisma/client";
import type { TransactionalEmailSender } from "../../../infra/email/transactional-email.js";
import { setTenantRlsContext } from "../../../database/rls.js";

/** A linha pendente permanece no banco até o envio ser confirmado. */
export async function recoverEmailChangeNotices(client: PrismaClient, sender: TransactionalEmailSender): Promise<void> {
  if (!sender.enabled) return;
  const tenants = await client.tenant.findMany({ select: { id: true } });
  for (const tenant of tenants) {
    for (let count = 0; count < 50; count++) {
      let sent: boolean;
      try {
        sent = await client.$transaction(async (tx) => {
        await setTenantRlsContext(tx, tenant.id);
        const rows = await tx.$queryRaw<Array<{ id: string; previous_email: string }>>`
          SELECT id, previous_email FROM user_email_changes
          WHERE tenant_id = ${tenant.id}::uuid AND previous_email IS NOT NULL AND notice_sent_at IS NULL
          ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1`;
        const row = rows[0];
        if (!row) return false;
        await sender.send({ to: row.previous_email, subject: "Pedido de alteração de e-mail", text: "Foi solicitado alterar o e-mail de acesso desta conta. A alteração só será concluída após confirmação no novo endereço.", html: "<p>Foi solicitado alterar o e-mail de acesso desta conta. A alteração só será concluída após confirmação no novo endereço.</p>" });
        await tx.$executeRaw`UPDATE user_email_changes SET notice_sent_at = now(), previous_email = NULL WHERE tenant_id = ${tenant.id}::uuid AND id = ${row.id}::uuid AND notice_sent_at IS NULL`;
        return true;
        }, { timeout: 30000 });
      } catch {
        break;
      }
      if (!sent) break;
    }
  }
}

/**
 * Marca o aviso do pedido como enviado e limpa o destino — chamada pelo handler do job `auth.email-change-notice`
 * (fila existente) depois do envio confirmado. Idempotente: só marca a linha ainda pendente (`notice_sent_at IS
 * NULL`); se o worker de recuperação já a marcou, aqui não muda nada. O destino sai da linha para a recuperação
 * periódica não reenviar.
 */
export async function markEmailChangeNoticeSent(client: PrismaClient, input: { tenantId: string; changeId: string }): Promise<void> {
  await client.$transaction(async (tx) => {
    await setTenantRlsContext(tx, input.tenantId);
    await tx.$executeRaw`UPDATE user_email_changes SET notice_sent_at = now(), previous_email = NULL WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.changeId}::uuid AND notice_sent_at IS NULL`;
  });
}

export async function recoverDefaultEmailChangeNotices(): Promise<void> {
  const [{ prisma }, { env }, { createTransactionalEmailSender, emailDeliveryConfigFromEnv }] = await Promise.all([
    import("../../../database/prisma.js"), import("../../../config/env.js"), import("../../../infra/email/create-email-sender.js"),
  ]);
  await recoverEmailChangeNotices(prisma, createTransactionalEmailSender(emailDeliveryConfigFromEnv(env)));
}
