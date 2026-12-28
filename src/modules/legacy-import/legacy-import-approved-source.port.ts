import type { RunLegacyImportInput } from "./import-batch.runner.js";
import type { LegacyImportYardSnapshot } from "./legacy-import-yard-input.js";

type SnapshotIdentity = Pick<RunLegacyImportInput,
  "sourceSystem" | "sourceSnapshot" | "extractorVersion" | "transformerVersion" | "dictionaryVersion" | "scope"
>;

export type LegacyImportSourceBinding = {
  readonly tenantId: string;
  readonly reference: string;
};

export type LegacyImportSourceApproval = SnapshotIdentity & LegacyImportSourceBinding &
  Pick<RunLegacyImportInput, "yardProjection" | "userProjection"> & {
    readonly sourceOrganizationMapVersion: string;
    readonly sourceOrganizationMap: NonNullable<RunLegacyImportInput["sourceOrganizationMap"]>;
  };

export type LegacyImportApprovedSnapshot = LegacyImportYardSnapshot & SnapshotIdentity &
  LegacyImportSourceBinding & Pick<RunLegacyImportInput, "columns">;

/** Uma referência de aprovação identifica os bytes imutáveis do snapshot e seu manifesto. */
export interface LegacyImportApprovedSource {
  findApproval(tenantId: string): Promise<LegacyImportSourceApproval | null>;
  /** O leitor operacional entrega as tabelas e o plano com o manifesto conferido para a referência. */
  readSnapshot(binding: LegacyImportSourceBinding): Promise<LegacyImportApprovedSnapshot | null>;
}
