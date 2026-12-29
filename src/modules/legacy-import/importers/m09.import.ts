// B-LEG-M09-01 — executor da fundação de remoção: aplica os planners do m09.ts contra um alvo injetado.
// Consome o plano de colunas M09 (acervo das 6 tabelas inteiras) e o de-para empresa→filial aprovado.
// Idempotência por origem+id legado (LegacyRecordMap): repetir o mesmo lote não duplica nada.
// Referência órfã, placa inválida, data impossível, estado ambíguo e prestador ambíguo vão à área de
// espera com código, fonte e ação humana — o original SEMPRE vai ao acervo antes de qualquer espera.
// Não abre banco, rede nem provedor: quem grava sob RLS é o repositório Prisma (alvo concreto).

import { randomBytes } from "node:crypto";

import type { LegacyColumnPlan } from "../legacy-column-plan.js";
import type { LegacyHistoricalRecordInput } from "../legacy-import.types.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import { transformLegacyRow, type LegacySourceRow } from "../legacy-row.transformer.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import {
  LEGACY_M09_KEY_COLUMNS,
  LEGACY_M09_TABLES,
  compileLegacyM09ColumnPlan,
  consolidateLegacyProviderVehicleAuthorizations,
  planLegacyAuthorityCredentials,
  planLegacyAuthorityUnits,
  planLegacyProviderVehicleAuthorizations,
  planLegacyProviderVehicles,
  planLegacyRemovalCalls,
  planLegacySeguradoraRows,
  planLegacyTowDrivers,
  planLegacyVeiculoCallFields,
  type AuthorityUnitKind,
  type LegacyM09Row,
  type PlannedRemovalCall,
  type PlannedVeiculoCallFields,
  type ProviderVehicleKind,
} from "./m09.js";

/**
 * Registro, em LegacyRecordMap, da data que cada linha de `veiculos_autorizados` deu ao reboque
 * (`<prefixo>AAAA-MM-DD`, ou `<prefixo>none` quando não deu nenhuma). Sem ele não há como saber se a data
 * atual é da linha, de outra linha ou de pessoa.
 */
export const AUTHORIZATION_GRANT_MODEL_PREFIX = "ProviderVehicle.authorized_until:";

export type LegacyAuthorizedProviderVehicle = {
  readonly providerVehicleId: string;
  readonly authorizedUntil: Date | null;
  /** Os `target_model` que ligam a linha a este reboque, inclusive os registros de data dada. */
  readonly targetModels: readonly string[];
};

function authorizationGrantModel(until: Date | null): string {
  return `${AUTHORIZATION_GRANT_MODEL_PREFIX}${until ? until.toISOString().slice(0, 10) : "none"}`;
}

/** A data atual veio desta linha? Vínculo de carga antiga não registrou a data: na dúvida, sim (não autoriza). */
function wasAuthorizedByRow(vehicle: LegacyAuthorizedProviderVehicle): boolean {
  if (!vehicle.authorizedUntil) return false;
  const grants = vehicle.targetModels.filter((model) => model.startsWith(AUTHORIZATION_GRANT_MODEL_PREFIX));
  if (grants.length === 0) return true;
  // A carga grava sempre meia-noite UTC; data com hora é de pessoa.
  return vehicle.authorizedUntil.getTime() % 86_400_000 === 0 && grants.includes(authorizationGrantModel(vehicle.authorizedUntil));
}

export const M09_CALL_WITHOUT_YARD_REASON = "Chamado sem pátio resolvido.";

export type M09ProjectionTarget = {
  /** Mapa origem+id → destino (idempotência). */
  resolveMap(sourceTable: string, sourceKey: string, targetModel: string): Promise<string | null>;
  putMap(input: {
    readonly sourceTable: string;
    readonly sourceKey: string;
    readonly targetModel: string;
    readonly targetId: string;
    readonly relationType: "1:1" | "1:N";
  }): Promise<void>;
  /** Acervo: grava o original íntegro + mapas de correspondência (idempotente por origem). */
  archive(record: LegacyHistoricalRecordInput): Promise<void>;
  hold(issue: LegacyImportIssueDraft): Promise<void>;
  resolveCallYardHold(sourceKeyRef: string): Promise<void>;
  resolveSupplierId(sourceKey: string): Promise<string | null>;
  resolveYardId(sourceKey: string): Promise<string | null>;
  /** Se o pátio (já resolvido por id no tenant) está ATIVO; falso para inexistente ou inativo. */
  resolveYardActive(yardId: string): Promise<boolean>;
  resolveBranchId(code: string): Promise<string | null>;
  resolveCityName(sourceKey: string): Promise<string | null>;
  resolveAuthorityUnit(sourceTable: string, sourceKey: string): Promise<{ readonly id: string; readonly name: string } | null>;
  ensureAuthorityUnit(input: {
    readonly sourceTable: string;
    readonly sourceKey: string;
    readonly kind: AuthorityUnitKind;
    readonly name: string;
    readonly parentUnitId: string | null;
    readonly defaultYardId: string | null;
    readonly isActive: boolean;
  }): Promise<{ readonly id: string }>;
  ensureProviderVehicle(input: {
    readonly sourceKey: string;
    readonly plate: string;
    readonly kind: ProviderVehicleKind;
    readonly supplierId: string;
    readonly isActive: boolean;
    readonly branchId: string | null;
  }): Promise<{ readonly id: string }>;
  findProviderVehicleIdsByPlate(plate: string): Promise<readonly string[]>;
  setProviderVehicleAuthorization(providerVehicleId: string, authorizedUntil: Date | null): Promise<void>;
  /** Todos os reboques que a linha de `veiculos_autorizados` já autorizou, em qualquer carga. */
  listProviderVehiclesAuthorizedBy(sourceKey: string): Promise<readonly LegacyAuthorizedProviderVehicle[]>;
  resolveMotoristaUserId(sourceKey: string): Promise<string | null>;
  /** Pátio único de lotação do usuário vinculado; `null` quando não há usuário ou há mais de um pátio no alcance. */
  resolveTowDriverYard(userId: string | null): Promise<string | null>;
  /** O pátio do de-para existe nesta organização? Id mal formado, inexistente ou alheio responde `false`. */
  confirmTowDriverYard(yardId: string): Promise<boolean>;
  /** Nome da pessoa ligada ao motorista (a Party que o M08 projetou); `null` quando não há pessoa ou nome. */
  resolveTowDriverName(sourceKey: string): Promise<string | null>;
  ensureTowDriver(input: {
    readonly sourceKey: string;
    readonly supplierId: string;
    readonly fullName: string | null;
    readonly yardId: string | null;
    readonly usualVehicleId: string | null;
    readonly userId: string | null;
    readonly isActive: boolean;
    readonly branchId: string | null;
  }): Promise<{ readonly id: string }>;
  ensureAuthorityCredential(input: {
    readonly sourceKey: string;
    readonly username: string;
    readonly authorityName: string;
    readonly agentName: string;
    readonly registrationNumber: string | null;
    readonly functionalCard: string | null;
    readonly authorityUnitId: string;
    readonly passwordHash: string;
    readonly status: "SUSPENDED" | "REVOKED";
  }): Promise<{ readonly id: string } | null>;
  /** O pátio padrão da unidade, ativo ou não; `null` quando ela não tem. */
  resolveUnitYard(unitId: string): Promise<{ readonly id: string; readonly active: boolean } | null>;
  ensureRemovalCall(input: {
    readonly call: PlannedRemovalCall;
    readonly authorityCredentialId: string | null;
    readonly authorityUnitId: string | null;
    readonly yardId: string | null;
    readonly driverUserId: string | null;
    readonly cityName: string | null;
  }): Promise<{ readonly workOrderId: string; readonly dispatchEventId: string | null; readonly yardId: string | null }>;
  resolveVeiculoWorkOrderId(sourceKey: string): Promise<string | null>;
  applyVeiculoCallFields(workOrderId: string, fields: PlannedVeiculoCallFields): Promise<void>;
};

export type ApplyLegacyM09FoundationInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  /** Inventário M09 versionado (92 colunas, 6 tabelas). */
  readonly inventory: readonly { readonly itemId: string; readonly description: string; readonly usage: string }[];
  readonly authorityUnitRows?: {
    readonly sectorRows: readonly LegacyM09Row[];
    readonly delegaciaRows: readonly LegacyM09Row[];
    readonly uopRows: readonly LegacyM09Row[];
  };
  readonly reboqueRows?: readonly LegacyM09Row[];
  readonly veiculoAutorizadoRows?: readonly LegacyM09Row[];
  readonly motoristaRows?: readonly LegacyM09Row[];
  readonly autoridadeRows?: readonly LegacyM09Row[];
  readonly atendimentoRows?: readonly LegacyM09Row[];
  readonly veiculoRows?: readonly LegacyM09Row[];
  readonly atendimentoSeguradoraRows?: readonly LegacyM09Row[];
  /** Departamentos: o acervo é preservado aqui; a projeção viva em Team é do M12-09 (reuso). */
  readonly departamentoRows?: readonly LegacyM09Row[];
  /** Usuarios (us_id, us_motorista) para resolver a conta do motorista por id, nunca por nome. */
  readonly userRows?: readonly LegacyM09Row[];
  /** De-para aprovado empresa antiga → filial (D-M02-7); nunca fornece tenant_id. */
  readonly sourceOrganizationMap?: Readonly<Record<string, string>>;
  /** B-CADASTROS-COMPLETOS (F7, desvio 2) — de-para aprovado motorista (mt_id) → id do pátio de lotação,
   *  para guincheiros da virada sem conta de usuário (ou com alcance ambíguo). O valor é o id ERP do pátio. */
  readonly towDriverYardMap?: Readonly<Record<string, string>>;
  readonly target: M09ProjectionTarget;
};

export type ApplyLegacyM09FoundationResult = {
  readonly archived: number;
  readonly held: number;
  readonly callsHeldWithoutYard: number;
  readonly units: number;
  readonly providerVehicles: number;
  readonly authorizations: number;
  readonly towDrivers: number;
  readonly credentials: number;
  readonly removalCalls: number;
  readonly veiculoFields: number;
  readonly seguradoraArchived: number;
};

export async function applyLegacyM09Foundation(input: ApplyLegacyM09FoundationInput): Promise<ApplyLegacyM09FoundationResult> {
  const columns = compileLegacyM09ColumnPlan(input.inventory);
  const organizationMap = input.sourceOrganizationMap ?? {};
  const towDriverYardMap = input.towDriverYardMap ?? {};
  const result = {
    archived: 0,
    held: 0,
    callsHeldWithoutYard: 0,
    units: 0,
    providerVehicles: 0,
    authorizations: 0,
    towDrivers: 0,
    credentials: 0,
    removalCalls: 0,
    veiculoFields: 0,
    seguradoraArchived: 0,
  };

  const hold = async (sourceTable: string, sourceKey: string, reason: string, issueCode: LegacyImportIssueDraft["issueCode"], severity: LegacyImportIssueDraft["severity"] = "blocking"): Promise<void> => {
    result.held += 1;
    await input.target.hold({
      sourceTable,
      sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, sourceTable, sourceKey),
      issueCode,
      severity,
      reason,
    });
  };

  const branchIdFor = async (sourceTable: string, sourceKey: string, code: string | null): Promise<string | null> => {
    if (!code) return null;
    const branchId = organizationMap[code];
    if (!branchId) {
      await hold(sourceTable, sourceKey, `Empresa antiga sem de-para aprovado: ${code}.`, "ORPHAN_PARENT");
      return null;
    }
    const resolved = await input.target.resolveBranchId(code);
    if (!resolved) {
      await hold(sourceTable, sourceKey, `Filial do de-para não pertence à organização: ${code}.`, "ORPHAN_PARENT");
      return null;
    }
    return resolved;
  };

  // 1) Acervo primeiro: o original íntegro de cada linha das 6 tabelas inteiras vai ao arquivo,
  //    mesmo quando a projeção viva ficar em espera (abraço de mãe — D-MIG-ABRACO-DE-MAE).
  const tableRows: Record<string, readonly LegacyM09Row[]> = {
    atendimento: input.atendimentoRows ?? [],
    atendimento_seguradora: input.atendimentoSeguradoraRows ?? [],
    autoridades: input.autoridadeRows ?? [],
    departamentos: input.departamentoRows ?? [],
    motoristas: input.motoristaRows ?? [],
    reboques: input.reboqueRows ?? [],
  };
  for (const table of LEGACY_M09_TABLES) {
    const tableColumns = columns.filter((column) => column.table === table);
    for (const row of tableRows[table]!) {
      const transformed = transformLegacyRow({
        sourceSystem: input.sourceSystem,
        table,
        keyColumns: [LEGACY_M09_KEY_COLUMNS[table]],
        businessDateColumn: table === "atendimento" || table === "atendimento_seguradora" ? "at_data" : undefined,
        columns: tableColumns,
      }, row as LegacySourceRow);
      const branchCode = empresaCode(row);
      const branchId = branchCode ? organizationMap[branchCode] ?? null : null;
      // Tabelas sem passo vivo próprio neste executor (seguradora = só histórico; departamentos = Team
      // pelo M12-09): a empresa sem de-para vira pendência aqui, uma única vez por linha.
      if (branchCode && !branchId && (table === "atendimento_seguradora" || table === "departamentos")) {
        await hold(table, transformed.record.sourceKey, `Empresa antiga sem de-para aprovado: ${branchCode}.`, "ORPHAN_PARENT");
      }
      await input.target.archive({ ...transformed.record, branchId });
      result.archived += 1;
      for (const issue of transformed.issues) {
        result.held += 1;
        await input.target.hold(issue);
      }
    }
  }

  // 2) Unidades da autoridade (setores → delegacias → UOP), antes das credenciais.
  if (input.authorityUnitRows) {
    const plan = planLegacyAuthorityUnits(input.authorityUnitRows);
    for (const item of plan.held) {
      await hold(item.sourceTable, item.sourceKey, `Unidade sem dado obrigatório: ${item.reason}.`, "UNKNOWN_CODE");
    }
    for (const unit of plan.units) {
      let parentUnitId: string | null = null;
      if (unit.parentSourceTable && unit.parentSourceKey) {
        parentUnitId = await input.target.resolveMap(unit.parentSourceTable, unit.parentSourceKey, "AuthorityUnit");
        if (!parentUnitId) {
          await hold(unit.sourceTable, unit.sourceKey, "Unidade pai não resolvida por id.", "ORPHAN_PARENT");
          continue;
        }
      }
      // Unidade nova exige pátio ativo. Na recarga, o pátio ativo já vinculado à unidade
      // prevalece, inclusive para UOP com outra indicação no legado.
      const existingUnitId = await input.target.resolveMap(unit.sourceTable, unit.sourceKey, "AuthorityUnit");
      const currentYard = existingUnitId ? await input.target.resolveUnitYard(existingUnitId) : null;
      let defaultYardId: string | null = null;
      if (!currentYard?.active && unit.yardSourceKey) {
        const yardId = await input.target.resolveYardId(unit.yardSourceKey);
        if (!yardId) {
          await hold(unit.sourceTable, unit.sourceKey, "Pátio padrão não resolvido por id.", "ORPHAN_PARENT");
          continue;
        }
        if (!(await input.target.resolveYardActive(yardId))) {
          await hold(unit.sourceTable, unit.sourceKey, "Pátio padrão inativo.", "ORPHAN_PARENT");
          continue;
        }
        defaultYardId = yardId;
      } else if (!existingUnitId) {
        await hold(unit.sourceTable, unit.sourceKey, "Unidade sem pátio no sistema antigo.", "ORPHAN_PARENT");
        continue;
      }
      const created = await input.target.ensureAuthorityUnit({
        sourceTable: unit.sourceTable,
        sourceKey: unit.sourceKey,
        kind: unit.kind,
        name: unit.name,
        parentUnitId,
        defaultYardId,
        isActive: unit.isActive,
      });
      await input.target.putMap({ sourceTable: unit.sourceTable, sourceKey: unit.sourceKey, targetModel: "AuthorityUnit", targetId: created.id, relationType: "1:1" });
      result.units += 1;
    }
  }

  // 3) Reboques/equipamentos → ProviderVehicle (prestador resolvido por id, nunca por nome).
  const reboquePlan = planLegacyProviderVehicles(input.reboqueRows ?? []);
  for (const item of reboquePlan.held) {
    await hold("reboques", item.sourceKey, `Reboque fora do domínio: ${item.reason}.`, item.reason === "unknown_type" ? "UNKNOWN_CODE" : "ORPHAN_PARENT");
  }
  for (const vehicle of reboquePlan.vehicles) {
    const supplierId = await input.target.resolveSupplierId(vehicle.supplierSourceKey);
    if (!supplierId) {
      await hold("reboques", vehicle.sourceKey, "Prestador do reboque não resolvido por id.", "ORPHAN_PARENT");
      continue;
    }
    const branchId = await branchIdFor("reboques", vehicle.sourceKey, vehicle.branchCode);
    if (vehicle.branchCode && !branchId) continue;
    const created = await input.target.ensureProviderVehicle({
      sourceKey: vehicle.sourceKey,
      plate: vehicle.plate,
      kind: vehicle.kind,
      supplierId,
      isActive: vehicle.isActive,
      branchId,
    });
    await input.target.putMap({ sourceTable: "reboques", sourceKey: vehicle.sourceKey, targetModel: "ProviderVehicle", targetId: created.id, relationType: "1:1" });
    result.providerVehicles += 1;
  }

  // 4) Validade do transportador autorizado → ProviderVehicle do reboque (placa normalizada).
  //    A linha só tira do reboque a data que ela mesma deu; data de outra linha ou de pessoa no ERP fica. A exceção é o
  //    vínculo de carga antiga, sem registro da data: na dúvida, perde a data. Duas origens com a mesma data exata não se
  //    distinguem, e a data sai. Linha ativa com data vence a do ERP.
  //    Limite: carga só de reboques, sem as autorizações, leva a data junto quando a placa muda. Carregue os dois juntos.
  const authorizationPlan = planLegacyProviderVehicleAuthorizations(input.veiculoAutorizadoRows ?? []);
  for (const item of authorizationPlan.held) {
    await hold("veiculos_autorizados", item.sourceKey, `Autorização fora do domínio: ${item.reason}.`, item.reason === "date_impossible" ? "DATE_IMPOSSIBLE" : "UNKNOWN_CODE", item.reason === "date_impossible" ? "review" : "blocking");
  }
  // Recarga: todo reboque que a linha já autorizou perde a data que ela deu; a decisão desta carga vem depois.
  for (const { sourceKey } of [...authorizationPlan.authorizations, ...authorizationPlan.held]) {
    for (const previous of await input.target.listProviderVehiclesAuthorizedBy(sourceKey)) {
      if (!wasAuthorizedByRow(previous)) continue;
      await input.target.setProviderVehicleAuthorization(previous.providerVehicleId, null);
    }
  }
  const branchBySourceKey = new Map<string, string>();
  for (const { sourceKey, companyCode } of authorizationPlan.authorizations) {
    if (!companyCode) await hold("veiculos_autorizados", sourceKey, "Autorização sem empresa antiga: não autoriza.", "ORPHAN_PARENT");
    const branchId = await branchIdFor("veiculos_autorizados", sourceKey, companyCode);
    if (branchId) branchBySourceKey.set(sourceKey, branchId);
  }
  // A espera guarda um registro por linha e código: os avisos vão juntos em UNKNOWN_CODE e o que impede, em ORPHAN_PARENT.
  for (const decision of consolidateLegacyProviderVehicleAuthorizations(authorizationPlan.authorizations, branchBySourceKey)) {
    for (const review of decision.reviews) await hold("veiculos_autorizados", review.sourceKey, review.reason, "UNKNOWN_CODE", "review");
    const vehicleIds = await input.target.findProviderVehicleIdsByPlate(decision.plate);
    if (vehicleIds.length !== 1) {
      const reason = vehicleIds.length === 0 ? "Reboque da autorização não encontrado pela placa normalizada." : "Mais de um reboque com a mesma placa normalizada.";
      for (const sourceKey of decision.sourceKeys) await hold("veiculos_autorizados", sourceKey, reason, "ORPHAN_PARENT");
      continue;
    }
    if (decision.branchConflict) {
      for (const sourceKey of decision.sourceKeys) await hold("veiculos_autorizados", sourceKey, "Placa autorizada em filiais diferentes: nenhuma data foi gravada.", "ORPHAN_PARENT");
    }
    // Sem data, nada a gravar: a que estas linhas deram já saiu acima, e a de outra origem não é delas.
    if (decision.authorizedUntil) await input.target.setProviderVehicleAuthorization(vehicleIds[0]!, decision.authorizedUntil);
    for (const { sourceKey, authorizedUntil } of decision.rows) {
      const given = decision.authorizedUntil ? authorizedUntil : null;
      await input.target.putMap({ sourceTable: "veiculos_autorizados", sourceKey, targetModel: "ProviderVehicle", targetId: vehicleIds[0]!, relationType: "1:1" });
      await input.target.putMap({ sourceTable: "veiculos_autorizados", sourceKey, targetModel: authorizationGrantModel(given), targetId: vehicleIds[0]!, relationType: "1:N" });
      result.authorizations += 1;
    }
  }

  // 5) Motoristas terceirizados → TowDriver (conta de usuário opcional, por id).
  const driverPlan = planLegacyTowDrivers(input.motoristaRows ?? []);
  for (const item of driverPlan.held) {
    await hold("motoristas", item.sourceKey, `Motorista fora do domínio: ${item.reason}.`, "ORPHAN_PARENT");
  }
  for (const driver of driverPlan.drivers) {
    const supplierId = await input.target.resolveSupplierId(driver.supplierSourceKey);
    if (!supplierId) {
      await hold("motoristas", driver.sourceKey, "Prestador do motorista não resolvido por id.", "ORPHAN_PARENT");
      continue;
    }
    let usualVehicleId: string | null = null;
    if (driver.usualPlate) {
      const ids = await input.target.findProviderVehicleIdsByPlate(driver.usualPlate);
      if (ids.length !== 1) {
        await hold("motoristas", driver.sourceKey, ids.length === 0 ? "Viatura usual não encontrada pela placa normalizada." : "Mais de uma viatura com a mesma placa normalizada.", "ORPHAN_PARENT");
        continue;
      }
      usualVehicleId = ids[0]!;
    }
    const userId = await input.target.resolveMotoristaUserId(driver.sourceKey);
    // B-CADASTROS-COMPLETOS (F7): o nome vem da pessoa ligada (M08); o M09 não traz coluna de nome. O pátio de
    // lotação vem do pátio único no alcance do usuário vinculado ou do de-para aprovado, conferido na organização.
    const fullName = await input.target.resolveTowDriverName(driver.sourceKey);
    let yardId = await input.target.resolveTowDriverYard(userId);
    const mappedYardId = towDriverYardMap[driver.sourceKey] ?? null;
    let invalidMappedYard = false;
    if (!yardId && mappedYardId) {
      if (await input.target.confirmTowDriverYard(mappedYardId)) yardId = mappedYardId;
      else invalidMappedYard = true;
    }
    // Guincheiro novo nunca nasce sem nome ou sem pátio; o que já existe só tem os vazios preenchidos.
    const exists = await input.target.resolveMap("motoristas", driver.sourceKey, "TowDriver");
    if (!exists && (!yardId || !fullName)) {
      const reasons: string[] = [];
      if (!fullName) reasons.push("Nome do motorista não informado: sem nome no legado e sem pessoa ligada.");
      if (invalidMappedYard) reasons.push("Pátio do motorista não resolvido: o pátio do de-para não existe nesta organização.");
      else if (!yardId) reasons.push("Pátio do motorista não resolvido: sem pátio único no alcance do usuário vinculado e sem de-para de pátio aprovado.");
      await hold("motoristas", driver.sourceKey, reasons.join(" "), "ORPHAN_PARENT");
      continue;
    }
    const branchId = await branchIdFor("motoristas", driver.sourceKey, driver.branchCode);
    if (driver.branchCode && !branchId) continue;
    const created = await input.target.ensureTowDriver({
      sourceKey: driver.sourceKey,
      supplierId,
      fullName,
      yardId,
      usualVehicleId,
      userId,
      isActive: driver.isActive,
      branchId,
    });
    await input.target.putMap({ sourceTable: "motoristas", sourceKey: driver.sourceKey, targetModel: "TowDriver", targetId: created.id, relationType: "1:1" });
    result.towDrivers += 1;
  }

  // 6) Autoridades → AuthorityCredential SUSPENDED (sem rastro de uso; conferência individual no bloco 02).
  const credentialPlan = planLegacyAuthorityCredentials(input.autoridadeRows ?? []);
  for (const item of credentialPlan.held) {
    await hold("autoridades", item.sourceKey, `Autoridade sem dado obrigatório: ${item.reason}.`, "UNKNOWN_CODE");
  }
  for (const credential of credentialPlan.credentials) {
    let unit: { id: string; name: string } | null = null;
    for (const ref of credential.unitRefs) {
      unit = await input.target.resolveAuthorityUnit(ref.sourceTable, ref.sourceKey);
      if (unit) break;
    }
    if (!unit) {
      await hold("autoridades", credential.sourceKey, "Unidade da autoridade não resolvida por id (órgão/delegacia/UOP/setor).", "ORPHAN_PARENT");
      continue;
    }
    // B-ORGAO-NASCE-COM-PATIO — credencial só nasce de unidade com pátio ATIVO (mesma regra da unidade).
    const unitYard = await input.target.resolveUnitYard(unit.id);
    if (!unitYard || !unitYard.active) {
      await hold("autoridades", credential.sourceKey, "Unidade da autoridade sem pátio ativo.", "ORPHAN_PARENT");
      continue;
    }
    const branchId = await branchIdFor("autoridades", credential.sourceKey, credential.branchCode);
    if (credential.branchCode && !branchId) continue;
    const created = await input.target.ensureAuthorityCredential({
      sourceKey: credential.sourceKey,
      username: credential.username,
      authorityName: unit.name,
      agentName: credential.agentName,
      registrationNumber: credential.registrationNumber,
      functionalCard: credential.functionalCard,
      authorityUnitId: unit.id,
      passwordHash: unusablePasswordHash(),
      status: credential.isActive ? "SUSPENDED" : "REVOKED",
    });
    if (!created) {
      await hold("autoridades", credential.sourceKey, "Unidade da autoridade sem pátio ativo.", "ORPHAN_PARENT");
      continue;
    }
    await input.target.putMap({ sourceTable: "autoridades", sourceKey: credential.sourceKey, targetModel: "AuthorityCredential", targetId: created.id, relationType: "1:1" });
    await input.target.putMap({ sourceTable: "autoridades", sourceKey: credential.sourceKey, targetModel: "AuthorityUnit", targetId: unit.id, relationType: "1:N" });
    result.credentials += 1;
  }

  // O pátio do chamado: o padrão da unidade resolvida; se ela não tem, o da primeira unidade da MESMA credencial que tiver (só
  // a UOP traz pátio do sistema antigo, e a credencial fica ligada ao órgão ou à delegacia quando há). A projeção exige
  // pátio ativo para uma nova ordem.
  const unitRefsByAuthority = new Map(credentialPlan.credentials.map((credential) => [credential.sourceKey, credential.unitRefs]));
  const yardIdForCall = async (call: PlannedRemovalCall, authorityUnitId: string | null): Promise<string | null> => {
    let yard = authorityUnitId ? await input.target.resolveUnitYard(authorityUnitId) : null;
    for (const ref of (call.authoritySourceKey && unitRefsByAuthority.get(call.authoritySourceKey)) || []) {
      if (yard) break;
      const unit = await input.target.resolveAuthorityUnit(ref.sourceTable, ref.sourceKey);
      yard = unit ? await input.target.resolveUnitYard(unit.id) : null;
    }
    return yard?.active ? yard.id : null;
  };

  // 7) Chamados → WorkOrder (+ FieldDispatchEvent quando houver conta de motorista resolvida por id).
  const callPlan = planLegacyRemovalCalls(input.atendimentoRows ?? []);
  for (const item of callPlan.held) {
    await hold("atendimento", item.sourceKey, `Chamado fora do domínio: ${item.reason}.`, item.reason === "date_impossible" ? "DATE_IMPOSSIBLE" : "AMBIGUOUS_OPEN_STATE", item.reason === "date_impossible" ? "review" : "blocking");
  }
  for (const call of callPlan.calls) {
    // O original encerrado já foi preservado no acervo no passo 1.
    if (call.status === "completed") continue;
    let authorityCredentialId: string | null = null;
    let authorityUnitId: string | null = null;
    if (call.authoritySourceKey) {
      authorityCredentialId = await input.target.resolveMap("autoridades", call.authoritySourceKey, "AuthorityCredential");
      if (!authorityCredentialId) {
        await hold("atendimento", call.sourceKey, "Autoridade do chamado não resolvida por id.", "ORPHAN_PARENT");
        continue;
      }
      authorityUnitId = await input.target.resolveMap("autoridades", call.authoritySourceKey, "AuthorityUnit");
    }
    let driverUserId: string | null = null;
    if (call.driverSourceKey) {
      const driverId = await input.target.resolveMap("motoristas", call.driverSourceKey, "TowDriver");
      if (!driverId) {
        await hold("atendimento", call.sourceKey, "Motorista do chamado não resolvido por id.", "ORPHAN_PARENT");
        continue;
      }
      driverUserId = await input.target.resolveMotoristaUserId(call.driverSourceKey);
    }
    const cityName = call.citySourceKey ? await input.target.resolveCityName(call.citySourceKey) : null;
    const branchId = await branchIdFor("atendimento", call.sourceKey, call.branchCode);
    if (call.branchCode && !branchId) continue;
    const yardId = await yardIdForCall(call, authorityUnitId);
    // A OS que uma carga anterior já criou segue como está; a nova só nasce com pátio.
    if (!yardId && !(await input.target.resolveMap("atendimento", call.sourceKey, "WorkOrder"))) {
      await hold("atendimento", call.sourceKey, M09_CALL_WITHOUT_YARD_REASON, "ORPHAN_PARENT");
      result.callsHeldWithoutYard += 1;
      continue; // OS-PATIO-CRIA:importacao
    }
    const created = await input.target.ensureRemovalCall({ call, authorityCredentialId, authorityUnitId, yardId, driverUserId, cityName });
    await input.target.putMap({ sourceTable: "atendimento", sourceKey: call.sourceKey, targetModel: "WorkOrder", targetId: created.workOrderId, relationType: "1:1" });
    if (created.dispatchEventId) {
      await input.target.putMap({ sourceTable: "atendimento", sourceKey: call.sourceKey, targetModel: "FieldDispatchEvent", targetId: created.dispatchEventId, relationType: "1:N" });
    }
    if (created.yardId) {
      await input.target.resolveCallYardHold(legacyIssueKeyRef(input.sourceSystem, "atendimento", call.sourceKey));
    }
    result.removalCalls += 1;
  }

  // 8) Colunas do M09 em veiculos → WorkOrder do processo (alvo resolvido por id; órfã vai à espera).
  const veiculoPlan = planLegacyVeiculoCallFields(input.veiculoRows ?? []);
  for (const fields of veiculoPlan.fields) {
    const workOrderId = await input.target.resolveVeiculoWorkOrderId(fields.sourceKey);
    if (!workOrderId) {
      await hold("veiculos", fields.sourceKey, "WorkOrder do veículo não resolvido por id (importação M01).", "ORPHAN_PARENT");
      continue;
    }
    await input.target.applyVeiculoCallFields(workOrderId, fields);
    result.veiculoFields += 1;
  }

  // 9) atendimento_seguradora: somente histórico/espera (P-M09-06=A) — o acervo já preservou acima.
  const seguradoraPlan = planLegacySeguradoraRows(input.atendimentoSeguradoraRows ?? []);
  for (const item of seguradoraPlan.held) {
    await hold("atendimento_seguradora", item.sourceKey, `Data impossível: ${item.reason}.`, "DATE_IMPOSSIBLE", "review");
  }
  result.seguradoraArchived = seguradoraPlan.archivedKeys.length;

  return result;
}

/** Hash inutilizável no formato self-describing da casa: salt e derivação ALEATÓRIOS (nunca senha real,
 * nunca servido). A credencial nasce SUSPENDED/REVOKED; o provisionamento real (bloco 02) rotaciona. */
function unusablePasswordHash(): string {
  const salt = randomBytes(16).toString("base64");
  const derived = randomBytes(32).toString("base64");
  return `scrypt$131072$8$1$${salt}$${derived}`;
}

function empresaCode(row: LegacyM09Row): string | null {
  const column = Object.keys(row).find((name) => /(?:^|_)empresa$/.test(name));
  if (!column) return null;
  const value = row[column];
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim();
  return normalized && normalized !== "0" ? normalized : null;
}
