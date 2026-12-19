// B-LEG-M05-05 F2b — leitor real do perfil de imposto do M05, para quem compõe o `PrismaLegacyImportRepository`.
// Fica FORA do grafo do importador (nenhum ponto de entrada da carga importa este arquivo): o caminho de carga só conhece a
// porta `LegacyM05TaxReader` (B-LEG-M14-05 C2/C4). A atribuição abaixo faz o compilador provar que a regra fiscal real
// satisfaz a forma local `M05TaxRule`.
import { fiscalMembershipDay, listFiscalConfigurationInTransaction } from "../fiscal/fiscal-prisma.repository.js";
import type { LegacyM05TaxReader } from "./legacy-import-prisma.repository.js";

export const legacyM05TaxReader: LegacyM05TaxReader = {
  businessDay: fiscalMembershipDay,
  readTaxRules: async (tx, tenantId, businessDay) => (await listFiscalConfigurationInTransaction(tx, tenantId, businessDay)).taxRules,
};
