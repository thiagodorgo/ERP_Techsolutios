import type { RunLegacyImportInput } from "./import-batch.runner.js";
import type { LegacyImportYardSnapshot } from "./legacy-import-yard-input.js";
import type { LegacyM01ProjectionSource } from "./legacy-import.types.js";

export type SnapshotIdentity = Pick<RunLegacyImportInput,
  "sourceSystem" | "sourceSnapshot" | "extractorVersion" | "transformerVersion" | "dictionaryVersion" | "scope"
>;

export type LegacyImportSourceBinding = {
  readonly tenantId: string;
  readonly reference: string;
};

/** Dados imutáveis da aprovação, vinculados à mesma referência do snapshot. */
export type LegacyImportApprovedM01Projection = LegacyM01ProjectionSource & {
  readonly contractVersion: string;
  readonly statusMapVersion: string;
  readonly cutoverDate: string;
  /** Chaves conferidas na origem para as quais o lote aprovou manter a espera. */
  readonly unmappedYardKeys: ReadonlySet<string>;
  readonly unmappedBranchKeys: ReadonlySet<string>;
};

export type LegacyImportSourceApproval = SnapshotIdentity & LegacyImportSourceBinding &
  Pick<RunLegacyImportInput, "yardProjection" | "userProjection"> & {
    readonly sourceOrganizationMapVersion: string;
    readonly sourceOrganizationMap: NonNullable<RunLegacyImportInput["sourceOrganizationMap"]>;
    /** Obrigatório para F6. Aprovações apenas de recorte podem não contemplar M01. */
    readonly m01Projection?: LegacyImportApprovedM01Projection;
    /** A projeção fiscal usa as linhas de patios do snapshot vinculado a esta aprovação. */
    readonly m05Projection?: Pick<NonNullable<RunLegacyImportInput["m05Projection"]>, "inventory" | "paidYardSourceKeys">;
  };

export type LegacyImportApprovedSnapshot = LegacyImportYardSnapshot & SnapshotIdentity &
  LegacyImportSourceBinding & Pick<RunLegacyImportInput, "columns">;

/** Uma referência de aprovação identifica os bytes imutáveis do snapshot e seu manifesto. */
export interface LegacyImportApprovedSource {
  /** Retorna somente uma aprovação vigente da organização pedida, incluindo os metadados do M01 quando aprovados. */
  findApproval(tenantId: string): Promise<LegacyImportSourceApproval | null>;
  /** O leitor operacional entrega as tabelas e o plano com o manifesto conferido para a referência. */
  readSnapshot(binding: LegacyImportSourceBinding): Promise<LegacyImportApprovedSnapshot | null>;
}
