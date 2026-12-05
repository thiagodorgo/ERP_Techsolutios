import type { AddressValue } from "../../../components/patterns/AddressFields";

// B-LEG-M12-12b — rascunho da entrada manual guardado NESTE navegador (item t4-01 da Tela 4, aprovado pelo dono): se
// a página cair, o que a pessoa digitou volta. Fica por organização; sai quando o processo é salvo ou quando a pessoa
// cancela. Só texto do formulário (nada de token nem identificador de sessão).

export type ProcessDraft = {
  readonly step: number;
  readonly profileId: string;
  readonly originAuthority: string;
  readonly yardId: string;
  readonly branchId: string;
  readonly uopId: string;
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
};

export const EMPTY_ADDRESS: AddressValue = { postalCode: "", street: "", number: "", complement: "", neighborhood: "", city: "", state: "", ibge: "" };

export const EMPTY_PROCESS_DRAFT: ProcessDraft = {
  step: 0,
  profileId: "",
  originAuthority: "",
  yardId: "",
  branchId: "",
  uopId: "",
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
};

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function processDraftKey(tenantId: string | undefined): string {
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
      }
    }
    return draft as ProcessDraft;
  } catch {
    return null;
  }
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
