import type { Prisma } from "@prisma/client";

import { env } from "../../config/env.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { ImpoundError, type ImpoundActorContext } from "./impound.types.js";

// B-LEG-M09-06 (G-CAMPOS) — prestador, guincheiro e credencial da autoridade do processo. A leitura reusa os
// cadastros, com o recorte DELES: o que o ator não alcança volta como inexistente, igual a um id desconhecido.
export type RemovalParties = {
  readonly supplierId?: string;
  readonly towDriverId?: string;
  readonly authorityCredentialId?: string;
};
// Ausente não mexe; `null` retira o vínculo.
export type RemovalPartiesPatch = { readonly [Field in keyof RemovalParties]: RemovalParties[Field] | null };

// Com `tx`, a leitura é feita sob trava, na transação que grava o processo.
export type RemovalPartyReader = {
  findSupplier(actor: ImpoundActorContext, id: string, tx?: Prisma.TransactionClient): Promise<{ readonly isActive: boolean } | undefined>;
  findTowDriver(actor: ImpoundActorContext, id: string, tx?: Prisma.TransactionClient): Promise<{ readonly isActive: boolean; readonly supplierId?: string } | undefined>;
  // Alcance de quem grava, lido com a pessoa travada.
  readReach(actor: ImpoundActorContext, tx: Prisma.TransactionClient): Promise<EffectiveUserAccessScope>;
  // `yardId` = pátio da unidade da autoridade; sem unidade ou sem pátio, a credencial é da organização inteira.
  findAuthorityCredential(actor: ImpoundActorContext, id: string, tx?: Prisma.TransactionClient): Promise<{ readonly status: string; readonly yardId: string | null } | undefined>;
};
// Repetida por quem grava, já com o processo travado (`undefined` na abertura).
export type RemovalPartiesCheck = (tx: Prisma.TransactionClient, locked?: RemovalParties) => Promise<void>;

export const defaultRemovalPartyReader: RemovalPartyReader = {
  async readReach(actor, tx) {
    return (await import("./impound.removal-parties-tx.js")).readActorReachInTx(tx, actor);
  },
  async findSupplier(actor, id, tx) {
    if (tx) return (await import("./impound.removal-parties-tx.js")).findSupplierInTx(tx, actor, id);
    const { createDefaultSupplierService } = await import("../suppliers/supplier.service.js");
    const service = await createDefaultSupplierService();
    return missingAsUndefined(() => service.get(actor, id));
  },
  async findTowDriver(actor, id, tx) {
    if (tx) return (await import("./impound.removal-parties-tx.js")).findTowDriverInTx(tx, actor, id);
    const { createDefaultTowDriverService } = await import("../tow-drivers/tow-driver.service.js");
    const service = await createDefaultTowDriverService();
    return missingAsUndefined(() => service.get(actor, id));
  },
  async findAuthorityCredential(actor, id, tx) {
    if (tx) return (await import("./impound.removal-parties-tx.js")).findAuthorityCredentialInTx(tx, actor, id);
    if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
      const { createDefaultAuthorityCredentialService } = await import("../authority/authority-credential.service.js");
      const service = await createDefaultAuthorityCredentialService();
      const credential = await missingAsUndefined(() => service.get(actor, id));
      if (!credential) return undefined;
      const { getMemoryAuthorityUnitRepository } = await import("../authority/authority-unit.repository.js");
      const unit = credential.authorityUnitId ? await getMemoryAuthorityUnitRepository().findById(actor.tenantId, credential.authorityUnitId) : undefined;
      return { status: credential.status, yardId: unit?.defaultYardId ?? null };
    }
    const [{ prisma }, { withTenantRls }] = await Promise.all([import("../../database/prisma.js"), import("../../database/rls.js")]);
    // Só a situação e o pátio da unidade: nome, matrícula e telefone do agente não entram neste caminho.
    const { findAuthorityCredentialInTx } = await import("./impound.removal-parties-tx.js");
    return withTenantRls(prisma, actor.tenantId, (own) => findAuthorityCredentialInTx(own, actor, id));
  },
};

async function missingAsUndefined<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 404) return undefined;
    throw error;
  }
}

const NOT_FOUND = {
  supplier_not_found: ["Prestador não encontrado.", "supplierId"],
  tow_driver_not_found: ["Guincheiro não encontrado.", "towDriverId"],
  authority_credential_not_found: ["Credencial da autoridade não encontrada.", "authorityCredentialId"],
} as const;

export function removalPartyNotFoundError(reason: keyof typeof NOT_FOUND): ImpoundError {
  const [message, field] = NOT_FOUND[reason];
  return new ImpoundError(404, "IMPOUND_REFERENCE_NOT_FOUND", reason, message, field);
}

function unprocessable(reason: string, message: string, field: string): ImpoundError {
  return new ImpoundError(422, "IMPOUND_INVALID", reason, message, field);
}

export function supplierInactiveError(): ImpoundError {
  return unprocessable("supplier_inactive", "O prestador está inativo. Escolha um prestador ativo.", "supplierId");
}

export function towDriverInactiveError(): ImpoundError {
  return unprocessable("tow_driver_inactive", "O guincheiro está inativo. Escolha um guincheiro ativo.", "towDriverId");
}

export function towDriverSupplierMismatchError(): ImpoundError {
  return unprocessable("tow_driver_supplier_mismatch", "O guincheiro não é deste prestador. Escolha um guincheiro do prestador.", "towDriverId");
}

export function authorityCredentialInactiveError(): ImpoundError {
  return unprocessable("authority_credential_inactive", "A credencial da autoridade não está ativa. Escolha uma credencial ativa.", "authorityCredentialId");
}
