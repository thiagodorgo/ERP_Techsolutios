import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { Request, Response } from "express";
import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import { requirePermission } from "../src/modules/core-saas/middleware/rbac.middleware.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle-prisma.repository.js";
import { readEffectiveReachInTx } from "../src/modules/core-saas/access-scope/effective-reach.js";
import { canAccessRequiredYard } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { RlsYardBranchReader, canWriteBranchResource, resolveReadableBranchResourceScope } from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import { createPersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { AuditLogRepository } from "../src/modules/core-saas/repositories/audit-log.repository.js";
import { EnterpriseAuditLogService } from "../src/modules/core-saas/audit/audit-log.service.js";
import { classifyCarrierTransition, evaluateCarrierLock, evaluateLockState, type CarrierDecision, type LockMoment } from "../src/modules/legacy-import/carrier-authorization-transition.js";
import { normalizeLegacyPlate, type LegacyM09Row } from "../src/modules/legacy-import/importers/m09.js";

type Mapping = Readonly<Record<string, string>>;
type Executor = Prisma.TransactionClient;

async function visibleRows(tx: Executor, tenantId: string, authorizations: readonly LegacyM09Row[], mapping: Mapping) {
  const organization = await tx.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
  if (!organization) throw new Error("organizacao_nao_encontrada");
  const destinations = [...new Set(Object.values(mapping))];
  if (destinations.some((value) => typeof value !== "string" || !value.trim())) throw new Error("de_para_invalido");
  const branches = await tx.branch.findMany({ where: { tenant_id: tenantId, id: { in: destinations } }, select: { id: true } });
  if (branches.length !== destinations.length) throw new Error("filial_fora_da_organizacao");
  const vehicles = await tx.providerVehicle.findMany({ where: { tenant_id: tenantId, is_active: true }, orderBy: { id: "asc" } });
  const ids = vehicles.map((vehicle) => vehicle.id);
  const maps = await tx.legacyRecordMap.findMany({ where: { tenant_id: tenantId, source_system: "patio_legacy", source_table: "reboques", target_model: "ProviderVehicle", target_id: { in: ids } }, select: { target_id: true } });
  const legacyIds = new Set(maps.map((map) => map.target_id));
  const counts = new Map<string, number>();
  for (const vehicle of vehicles) {
    const plate = normalizeLegacyPlate(vehicle.plate);
    if (!plate) throw new Error("placa_invalida");
    counts.set(plate, (counts.get(plate) ?? 0) + 1);
  }
  const branchBySourceKey = new Map<string, string>();
  for (const row of authorizations) {
    const company = String(row.va_empresa ?? "").trim();
    const key = String(row.va_id ?? "").trim();
    if (mapping[company] && key) branchBySourceKey.set(key, mapping[company]!);
  }
  return classifyCarrierTransition(vehicles.map((v) => ({
    id: v.id, tenantId: v.tenant_id, plate: v.plate, isActive: v.is_active,
    authorizedUntil: v.authorized_until, fromLegacy: legacyIds.has(v.id),
    activeWithSamePlate: counts.get(normalizeLegacyPlate(v.plate)!)!,
  })), { authorizations, branchBySourceKey }, new Date());
}

async function startReadOnly(tx: Executor) {
  await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
  await tx.$executeRaw`SET LOCAL row_security = off`;
}

export async function listTransition(db: PrismaClient, tenantId: string, authorizations: readonly LegacyM09Row[], mapping: Mapping) {
  return db.$transaction(async (tx) => {
    await startReadOnly(tx);
    return visibleRows(tx, tenantId, authorizations, mapping);
  });
}

export async function assertPatchPermission(input: {
  tenantId: string; userId: string; roles: readonly Role[]; permissions: readonly Permission[]; deniedPermissions?: readonly Permission[];
}): Promise<void> {
  let allowed = false;
  const request = {
    tenantContext: { ...input, explicitPermissions: false }, method: "PATCH", baseUrl: "/api/v1",
    path: "/provider-vehicles/vehicle", route: { path: "/provider-vehicles/:vehicleId" }, header: () => undefined,
  } as unknown as Request;
  const response = { status: () => ({ json: () => undefined }) } as unknown as Response;
  await requirePermission("provider_vehicles:update")(request, response, () => { allowed = true; });
  if (!allowed) throw new Error("operador_sem_permissao");
}

export function shouldApply(apply: boolean, write: boolean): boolean {
  return apply && write;
}

// Usa o mesmo filtro de prestador/visibilidade e a mesma trava de pátio do PATCH.
export async function assertOperatorMayRecover(
  findVisible: () => Promise<{ readonly yardId?: string | null } | undefined>,
  canReachYard: (yardId: string) => Promise<boolean>,
): Promise<void> {
  const vehicle = await findVisible();
  if (!vehicle || (vehicle.yardId != null && !(await canReachYard(vehicle.yardId)))) throw new Error("reboque_fora_do_alcance");
}

export type ApplyRequest = {
  tenantId: string; operatorId: string; authorization: string;
  authorizations: readonly LegacyM09Row[]; mapping: Mapping;
};
export async function applyTransition(db: PrismaClient, input: ApplyRequest): Promise<number> {
  if (!input.tenantId.trim() || !input.operatorId.trim() || !input.authorization.trim()) throw new Error("autorizacao_operador_organizacao_obrigatorios");
  // O resolvedor da rota roda na MESMA transação serializável que a gravação e a auditoria.
  const serialClient = { $transaction: (work: (tx: Executor) => Promise<unknown>) => db.$transaction(work, { isolationLevel: "Serializable" }) } as unknown as PrismaClient;
  return withTenantRls(serialClient, input.tenantId, async (tx) => {
    const currentTxClient = { $transaction: (work: (current: Executor) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
    const access = await createPersistentAuthorizationResolver(currentTxClient)({ tenantId: input.tenantId, userId: input.operatorId });
    await assertPatchPermission({ tenantId: input.tenantId, userId: input.operatorId, ...access });
    const user = await tx.user.findFirst({ where: { id: input.operatorId, tenant_id: input.tenantId, status: "active" }, select: { id: true } });
    if (!user) throw new Error("operador_inativo_ou_alheio");
    await tx.$queryRaw`SELECT id FROM provider_vehicles WHERE tenant_id = ${input.tenantId}::uuid ORDER BY id FOR UPDATE`;
    const result = await visibleRows(tx, input.tenantId, input.authorizations, input.mapping);
    let changed = 0;
    const actor = { tenantId: input.tenantId, userId: input.operatorId };
    const reach = await readEffectiveReachInTx(tx, actor);
    const readable = await resolveReadableBranchResourceScope(reach, new RlsYardBranchReader(currentTxClient), input.tenantId);
    const vehicles = new PrismaProviderVehicleRepository(tx);
    // Recuperar é editar: como no PATCH, além de ver a viatura é preciso poder gravar na filial dela.
    const findEditable = async (id: string) => {
      const vehicle = await vehicles.findVisibleById(actor, id, reach, readable);
      return vehicle && canWriteBranchResource(reach, vehicle.branchId ?? null) ? vehicle : undefined;
    };
    for (const row of result.rows) {
      if (row.group !== "RECUPERAR" || !row.recoverUntil) continue;
      await assertOperatorMayRecover(() => findEditable(row.id), async (yardId) => canAccessRequiredYard(reach, yardId));
      const updated = await tx.providerVehicle.updateMany({ where: { id: row.id, tenant_id: input.tenantId, is_active: true, authorized_until: null }, data: { authorized_until: row.recoverUntil, updated_by: input.operatorId } });
      if (updated.count !== 1) continue;
      await new EnterpriseAuditLogService(new AuditLogRepository(tx), { publishEvent: false }).record({
        tenantId: input.tenantId, actorId: input.operatorId, action: "provider_vehicle.authorization_recovered", resourceType: "provider_vehicle", resourceId: row.id,
        metadata: { aprovacao: input.authorization, validade: row.recoverUntil.toISOString(), placa: row.plate },
      });
      changed++;
    }
    return changed;
  });
}

export async function lockTransition(db: PrismaClient, moment: LockMoment, bank: string, tenantId: string, authorizations?: readonly LegacyM09Row[], mapping?: Mapping, decisions: readonly CarrierDecision[] = []) {
  return db.$transaction(async (tx) => {
    await startReadOnly(tx);
    const [state] = await tx.$queryRaw<Array<{ banco: string; visao_total: boolean; tabela: string | null; migracoes: string | null }>>`
      SELECT current_database() AS banco, (r.rolsuper OR r.rolbypassrls) AS visao_total,
        to_regclass('public.provider_vehicles')::text AS tabela, to_regclass('public._prisma_migrations')::text AS migracoes
      FROM pg_roles r WHERE r.rolname = current_user`;
    if (!state || !state.migracoes) return "NAO_MEDIU" as const;
    const [migration] = await tx.$queryRaw<Array<{ presente: boolean }>>`SELECT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '20261203120000_add_m09_removal_foundation' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS presente`;
    const org = await tx.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
    const bancoConfirmado = state.banco === bank && !!org;
    let reboques = 0, semData = 0;
    if (state.tabela) {
      reboques = await tx.providerVehicle.count({ where: { tenant_id: tenantId, is_active: true } });
      semData = await tx.providerVehicle.count({ where: { tenant_id: tenantId, is_active: true, authorized_until: null } });
    }
    const gate = evaluateLockState(moment, { bancoConfirmado, visaoTotal: state.visao_total, temTabela: !!state.tabela, temMigracao: !!migration?.presente, reboques, semData });
    if (moment === "depois" && (!authorizations || !mapping)) return "NAO_MEDIU" as const;
    if (gate !== "AVALIAR_LISTA") return gate;
    if (!authorizations || !mapping) return "NAO_MEDIU" as const;
    const result = await visibleRows(tx, tenantId, authorizations, mapping);
    return evaluateCarrierLock(result.rows, decisions).status;
  });
}

function argsOf(args: string[]) {
  const result = new Map<string, string | true>();
  const flags = new Set(["--lista", "--aplicar", "--gravar"]);
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    if (!["--lista", "--aplicar", "--gravar", "--trava", "--legado", "--de-para", "--organizacao", "--organizacao-esperada", "--banco", "--operador", "--autorizacao", "--decisoes"].includes(key)) throw new Error(`argumento_desconhecido:${key}`);
    if (!key.startsWith("--") || result.has(key)) throw new Error("argumento_invalido");
    if (flags.has(key)) result.set(key, true);
    else { const value = args[++i]; if (!value || value.startsWith("--")) throw new Error(`valor_ausente:${key}`); result.set(key, value); }
  }
  return result;
}
function value(args: Map<string, string | true>, key: string): string {
  const value = args.get(key);
  if (typeof value !== "string" || !value.trim()) throw new Error(`argumento_obrigatorio:${key}`);
  return value;
}
async function readInputs(args: Map<string, string | true>) {
  const authorizations: unknown = JSON.parse(await readFile(value(args, "--legado"), "utf8"));
  const mapping: unknown = JSON.parse(await readFile(value(args, "--de-para"), "utf8"));
  if (!Array.isArray(authorizations) || authorizations.some((row) => !row || typeof row !== "object" || Array.isArray(row))) throw new Error("legado_invalido");
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw new Error("de_para_invalido");
  return { authorizations: authorizations as LegacyM09Row[], mapping: mapping as Mapping };
}
async function main() {
  const args = argsOf(process.argv.slice(2));
  const modes = [args.has("--lista"), args.has("--aplicar"), args.has("--trava")].filter(Boolean).length;
  if (modes !== 1) throw new Error("informe_um_modo");
  if (args.has("--gravar") && !args.has("--aplicar")) throw new Error("gravar_exige_aplicar");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL_obrigatorio");
  const db = createPrismaClient(url);
  try {
    if (args.has("--trava")) {
      const moment = value(args, "--trava");
      if (moment !== "antes" && moment !== "migrado" && moment !== "depois") throw new Error("momento_invalido");
      const input = args.has("--legado") && args.has("--de-para") ? await readInputs(args) : undefined;
      const decisions: CarrierDecision[] = args.has("--decisoes") ? JSON.parse(await readFile(value(args, "--decisoes"), "utf8")) : [];
      if (!Array.isArray(decisions)) throw new Error("decisoes_invalidas");
      const status = await lockTransition(db, moment, value(args, "--banco"), value(args, "--organizacao-esperada"), input?.authorizations, input?.mapping, decisions);
      console.log(JSON.stringify({ status }));
      return status === "PASSA" ? 0 : status === "PENDENTE" ? 1 : 2;
    }
    const tenantId = value(args, "--organizacao");
    const input = await readInputs(args);
    if (shouldApply(args.has("--aplicar"), args.has("--gravar"))) {
      const changed = await applyTransition(db, { tenantId, operatorId: value(args, "--operador"), authorization: value(args, "--autorizacao"), ...input });
      console.log(JSON.stringify({ gravados: changed }));
      return 0;
    }
    const result = await listTransition(db, tenantId, input.authorizations, input.mapping);
    console.log(JSON.stringify(result));
    return result.rows.length ? 1 : 0;
  } finally { await db.$disconnect(); }
}
if (process.argv[1] && pathToFileURL(fileURLToPath(pathToFileURL(process.argv[1]))).href === import.meta.url) {
  main().then((code) => { process.exitCode = code; }).catch((error: unknown) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 2; });
}
