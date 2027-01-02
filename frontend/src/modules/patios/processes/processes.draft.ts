import type { AddressValue } from "../../../components/patterns/AddressFields";
import type { ProcessChargeItemInput } from "./processes.types";

// B-LEG-M12-12b — rascunho da entrada manual guardado NESTE navegador (item t4-01 da Tela 4, aprovado pelo dono): se
// a página cair, o que a pessoa digitou volta. Fica por organização E por pessoa: em computador dividido, ninguém herda os
// dados nem a chave do outro. Sai quando o processo é salvo ou quando a pessoa cancela. Só texto do formulário e a chave do
// envio (nada de token nem identificador de sessão).

export type ProcessDraft = {
  // B-GRV-PROCESSO-ENTRADA-REENVIO — chave do envio: a mesma depois de uma queda, nova depois de salvar ou cancelar.
  readonly actionId: string;
  readonly step: number;
  readonly profileId: string;
  readonly originAuthority: string;
  readonly yardId: string;
  readonly branchId: string;
  readonly uopId: string;
  readonly supplierId: string;
  readonly towDriverId: string;
  readonly authorityCredentialId: string;
  readonly plate: string;
  readonly chassis: string;
  readonly renavam: string;
  readonly brand: string;
  readonly model: string;
  readonly color: string;
  readonly year: string;
  readonly vehicleTypeId: string;
  readonly sealNumber: string;
  readonly engineNumber: string;
  readonly removalDocumentNumber: string;
  readonly driverName: string;
  readonly removalCalledTime: string;
  readonly removalArrivalTime: string;
  readonly removalDistanceKm: string;
  readonly removalOriginCity: string;
  readonly removalDestinationCity: string;
  readonly ownerName: string;
  readonly ownerAddress: AddressValue;
  readonly unidentified: boolean;
  readonly unidentifiedReason: string;
  readonly legalBasis: string;
  readonly caseNumber: string;
  // B-LEG-M12-12C — data de entrada (valor do campo datetime-local), motivo de lançamento de outro dia, os itens de
  // cobrança confirmados e se a pessoa já mexeu neles (sem mexer, a prévia marca todos os sugeridos).
  readonly enteredAt: string;
  /** A pessoa mexeu na hora (ou já a enviou): só assim ela sobrevive a fechar a janela. */
  readonly enteredAtTouched: boolean;
  readonly entryDateReason: string;
  readonly chargeItems: readonly ProcessChargeItemInput[];
  readonly chargeItemsTouched: boolean;
};

export const EMPTY_ADDRESS: AddressValue = { postalCode: "", street: "", number: "", complement: "", neighborhood: "", city: "", state: "", ibge: "" };

export const EMPTY_PROCESS_DRAFT: ProcessDraft = {
  actionId: "",
  step: 0,
  profileId: "",
  originAuthority: "",
  yardId: "",
  branchId: "",
  uopId: "",
  supplierId: "",
  towDriverId: "",
  authorityCredentialId: "",
  plate: "",
  chassis: "",
  renavam: "",
  brand: "",
  model: "",
  color: "",
  year: "",
  vehicleTypeId: "",
  sealNumber: "",
  engineNumber: "",
  removalDocumentNumber: "",
  driverName: "",
  removalCalledTime: "",
  removalArrivalTime: "",
  removalDistanceKm: "",
  removalOriginCity: "",
  removalDestinationCity: "",
  ownerName: "",
  ownerAddress: EMPTY_ADDRESS,
  unidentified: false,
  unidentifiedReason: "",
  legalBasis: "",
  caseNumber: "",
  enteredAt: "",
  enteredAtTouched: false,
  entryDateReason: "",
  chargeItems: [],
  chargeItemsTouched: false,
};

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function processDraftKey(tenantId: string | undefined, userId?: string): string {
  return `${legacyProcessDraftKey(tenantId)}:${userId ?? "sem-pessoa"}`;
}

/** O rascunho antigo, só por organização: podia ser de outra pessoa. A tela o apaga ao abrir, sem ler. */
export function legacyProcessDraftKey(tenantId: string | undefined): string {
  return `erp:patios:novo-processo:rascunho:${tenantId ?? "sem-organizacao"}`;
}

function browserStorage(): DraftStorage | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Lê o rascunho; formato estranho ou armazenamento indisponível = sem rascunho (nunca quebra a tela). */
export function readProcessDraft(key: string, storage: DraftStorage | null = browserStorage()): ProcessDraft | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const draft: Record<string, unknown> = { ...EMPTY_PROCESS_DRAFT };
    for (const [field, empty] of Object.entries(EMPTY_PROCESS_DRAFT)) {
      const value = record[field];
      if (typeof empty === "string" && typeof value === "string") draft[field] = value;
      else if (typeof empty === "boolean" && typeof value === "boolean") draft[field] = value;
      else if (typeof empty === "number" && typeof value === "number" && Number.isInteger(value)) draft[field] = Math.min(Math.max(value, 0), 2);
      else if (field === "ownerAddress" && value && typeof value === "object" && !Array.isArray(value)) {
        const address = value as Record<string, unknown>;
        draft.ownerAddress = Object.fromEntries(
          Object.keys(EMPTY_ADDRESS).map((part) => [part, typeof address[part] === "string" ? address[part] : ""]),
        );
      } else if (field === "chargeItems" && Array.isArray(value)) {
        draft.chargeItems = value.map(readDraftChargeItem).filter((item): item is ProcessChargeItemInput => item !== null);
      }
    }
    // Rascunho de antes da marca: não se sabe se a hora foi digitada, então ela fica.
    if (typeof record.enteredAtTouched !== "boolean") draft.enteredAtTouched = draft.enteredAt !== "";
    return draft as ProcessDraft;
  } catch {
    return null;
  }
}

// Item guardado no rascunho: só os campos de texto conhecidos; qualquer coisa fora do formato cai fora.
function readDraftChargeItem(value: unknown): ProcessChargeItemInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const text = (key: string) => (typeof item[key] === "string" && (item[key] as string).trim() ? (item[key] as string) : null);
  const tariffId = text("tariffId");
  const serviceCatalogId = text("serviceCatalogId");
  const quantity = text("quantity");
  const unitAmount = text("unitAmount");
  const currency = text("currency");
  if (item.kind !== "REMOVAL" || !tariffId || !serviceCatalogId || !quantity || !unitAmount || !currency) return null;
  return { source: "PROFILE_REMOVAL", kind: "REMOVAL", tariffId, serviceCatalogId, quantity, unitAmount, currency };
}

export function writeProcessDraft(key: string, draft: ProcessDraft, storage: DraftStorage | null = browserStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(draft));
  } catch {
    // Armazenamento cheio ou bloqueado: o rascunho é conveniência, a tela segue sem ele.
  }
}

export function clearProcessDraft(key: string, storage: DraftStorage | null = browserStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // idem
  }
}
