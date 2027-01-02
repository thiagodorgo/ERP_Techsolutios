// B-CONFIGURACOES-USUARIO (F2) — os aparelhos conectados e os últimos acessos da PRÓPRIA pessoa, nesta organização.
// Toda consulta leva a organização e a pessoa da sessão. Sessão de colega, de outra organização, inexistente ou já
// encerrada dá o mesmo 404: ninguém descobre se um identificador existe.

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { AuthSessionRepository } from "../auth/repositories/auth-session.repository.js";
import { lockPersonForAccessEnd, revokeTrustedBrowsers } from "../auth/repositories/trusted-browser-revocation.js";
import { deviceLabelFromUserAgent } from "../auth/services/session-admin.service.js";
import { UUID_PATTERN } from "../auth/services/session-liveness.service.js";
import { AccountError } from "./account-preferences.js";
import type { AccountActor } from "./account.service.js";

const RECENT_ACCESS_LIMIT = 10;

export type AccountSessionActor = AccountActor & { readonly sessionId?: string };

export type OwnSessions = {
  readonly devices: readonly {
    readonly id: string;
    readonly deviceLabel: string;
    readonly signedInAt: Date;
    readonly lastActivityAt: Date;
    readonly current: boolean;
  }[];
  readonly recentAccesses: readonly { readonly deviceLabel: string; readonly signedInAt: Date; readonly current: boolean }[];
};

function sessionNotFound(): AccountError {
  return new AccountError(404, "NOT_FOUND", "session_not_found", "Aparelho não encontrado.");
}

export class AccountSessionsService {
  constructor(private readonly prismaClient: PrismaClient) {}

  async list(actor: AccountSessionActor): Promise<OwnSessions> {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const sessions = new AuthSessionRepository(tx);
      const active = await sessions.listOwnActive(actor.tenantId, actor.userId);
      const recent = await sessions.listOwnRecent(actor.tenantId, actor.userId, RECENT_ACCESS_LIMIT);
      return {
        devices: active.map((row) => ({
          id: row.id,
          deviceLabel: deviceLabelFromUserAgent(row.user_agent),
          signedInAt: row.created_at,
          lastActivityAt: row.updated_at,
          current: row.id === actor.sessionId,
        })),
        recentAccesses: recent.map((row) => ({
          deviceLabel: deviceLabelFromUserAgent(row.user_agent),
          signedInAt: row.created_at,
          current: row.id === actor.sessionId,
        })),
      };
    });
  }

  async revokeOne(actor: AccountSessionActor, sessionId: string): Promise<void> {
    if (!UUID_PATTERN.test(sessionId)) throw sessionNotFound();
    const revoked = await withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const sessions = new AuthSessionRepository(tx);
      await lockPersonForAccessEnd(tx, actor.tenantId, actor.userId);
      const session = await sessions.findByIdForTenant(sessionId, actor.tenantId);
      if (session?.user_id !== actor.userId) throw sessionNotFound();
      // B-MFA-CONFIAR-30 — não se sabe qual confiança é a do aparelho: encerrar um acesso cancela todas, mesmo que ele já
      // tenha acabado. Por isso o 404 de "já encerrado" sai depois de a transação confirmar.
      await revokeTrustedBrowsers(tx, { tenantId: actor.tenantId, userId: actor.userId, reason: "access_ended", now: new Date() });
      const { count } = await sessions.revokeOwnById(actor.tenantId, actor.userId, sessionId);
      if (count === 0) return false;
      await tx.auditLog.create({
        data: {
          tenant_id: actor.tenantId,
          actor_user_id: actor.userId,
          action: "account.session_revoked",
          entity: "auth_session",
          entity_id: sessionId,
          metadata: {},
        },
      });
      return true;
    });
    if (!revoked) throw sessionNotFound();
  }

  async revokeOthers(actor: AccountSessionActor): Promise<void> {
    const currentSessionId = actor.sessionId;
    // Sem saber qual é a atual, derrubar "as outras" derrubaria também esta.
    if (!currentSessionId) {
      throw new AccountError(409, "CONFLICT", "current_session_unknown", "Entre de novo para usar esta ação.");
    }
    await withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      await lockPersonForAccessEnd(tx, actor.tenantId, actor.userId);
      await revokeTrustedBrowsers(tx, { tenantId: actor.tenantId, userId: actor.userId, reason: "access_ended", now: new Date() });
      const { count } = await new AuthSessionRepository(tx).revokeOwnOthers(actor.tenantId, actor.userId, currentSessionId);
      if (count === 0) return;
      await tx.auditLog.create({
        data: {
          tenant_id: actor.tenantId,
          actor_user_id: actor.userId,
          action: "account.other_sessions_revoked",
          entity: "user",
          entity_id: actor.userId,
          metadata: { revokedSessions: count },
        },
      });
    });
  }
}

let defaultService: AccountSessionsService | undefined;

export async function getAccountSessionsService(): Promise<AccountSessionsService> {
  if (!defaultService) {
    const { prisma } = await import("../../database/prisma.js");
    defaultService = new AccountSessionsService(prisma);
  }
  return defaultService;
}
