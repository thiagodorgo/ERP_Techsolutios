// B-LEG-M05-05 F2b — leitor real do perfil de imposto do M05, para quem compõe o `PrismaLegacyImportRepository`.
// A fábrica de produção compõe a porta `LegacyM05TaxReader` (B-LEG-M14-05 C2/C4).
// O projetor M05 conhece só a porta, e o compilador confere a forma local `M05TaxRule`.
import { fiscalMembershipDay, listFiscalConfigurationInTransaction } from "../fiscal/fiscal-prisma.repository.js";
import type { LegacyM05TaxReader } from "./legacy-import-prisma.repository.js";

export const legacyM05TaxReader: LegacyM05TaxReader = {
  businessDay: fiscalMembershipDay,
  readTaxRules: async (tx, tenantId, businessDay) => (await listFiscalConfigurationInTransaction(tx, tenantId, businessDay)).taxRules,
};
