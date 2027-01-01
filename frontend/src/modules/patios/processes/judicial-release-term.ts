import { apiRequest } from "../../../services/api/client";
import type { IssuingLetterhead } from "../../registry/branches/branches.types";
import type { ReleaseTerm } from "../release/release.types";
import { getYard } from "../yards/yards.service";
import type { YardItem } from "../yards/yards.types";
import { listTermHistory } from "./exit-documents.service";
import type { ExitDocumentsApiContext } from "./exit-documents.types";
import { getIssuingLetterhead, getProcess } from "./processes.service";
import type { ProcessDetail } from "./processes.types";

// Termo de liberação por ordem judicial. O servidor guarda o retrato na saída (GET …/documents/:id); aqui ele é só lido.
// O que o retrato não traz (timbre, pátio, chassi, Renavam, cor) vem do cadastro e completa a folha; nada do retrato é
// trocado por dado de hoje.

export type JudicialTermSnapshot = {
  readonly vehiclePlate: string;
  readonly vehicleBrand: string;
  readonly vehicleModel: string;
  readonly enteredAt: string | null;
  readonly timeZone?: string;
  readonly officerName: string;
  readonly officerFunctionalId: string;
  readonly yardName: string;
  readonly courtCaseNumber: string;
  readonly courtName: string;
  readonly orderReference: string;
  /** null = o perfil não vê valores. */
  readonly debtOpenAmount: string | null;
  readonly exitAt: string;
};

export type JudicialTermSource = {
  readonly snapshot: JudicialTermSnapshot;
  readonly process: ProcessDetail | null;
  readonly letterhead: IssuingLetterhead | null;
  readonly yard: YardItem | null;
};

export class JudicialTermError extends Error {
  constructor(readonly kind: "forbidden" | "not_found" | "invalid" | "unavailable") {
    super(kind);
    this.name = "JudicialTermError";
  }
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** Retrato ilegível → null (a tela mostra o erro; nunca uma folha oficial com dado obrigatório faltando). */
export function adaptJudicialTerm(response: unknown, documentId: string): JudicialTermSnapshot | null {
  const row = record(record(response)?.data);
  const payload = record(row?.payload);
  if (!row || !payload || row.documentType !== "JUDICIAL_RELEASE_TERM" || row.documentId !== documentId) return null;
  const text = (key: string) => (typeof payload[key] === "string" ? (payload[key] as string).trim() : "");
  const isDate = (value: string) => value !== "" && !Number.isNaN(Date.parse(value));
  const debt = payload.debtOpenAmount;
  if (debt !== null && (typeof debt !== "string" || !/^\d+(\.\d{1,2})?$/.test(debt))) return null;
  const required = ["officerName", "courtCaseNumber", "courtName", "orderReference"];
  if (required.some((key) => !text(key)) || !isDate(text("exitAt"))) return null;
  return {
    vehiclePlate: text("vehiclePlate"),
    vehicleBrand: text("vehicleBrand"),
    vehicleModel: text("vehicleModel"),
    enteredAt: isDate(text("enteredAt")) ? text("enteredAt") : null,
    ...(text("timeZone") ? { timeZone: text("timeZone") } : {}),
    officerName: text("officerName"),
    officerFunctionalId: text("officerFunctionalId"),
    yardName: text("yardName"),
    courtCaseNumber: text("courtCaseNumber"),
    courtName: text("courtName"),
    orderReference: text("orderReference"),
    debtOpenAmount: debt as string | null,
    exitAt: text("exitAt"),
  };
}

/** `documentId` ausente → o termo judicial mais recente do processo. */
export async function loadJudicialTerm(
  context: ExitDocumentsApiContext,
  processId: string,
  documentId?: string,
  version?: number,
): Promise<JudicialTermSource> {
  let snapshot: JudicialTermSnapshot | null;
  try {
    let id = documentId;
    let wanted = version;
    if (!id) {
      const latest = (await listTermHistory(context, processId)).find((term) => term.documentType === "JUDICIAL_RELEASE_TERM");
      if (!latest) throw new JudicialTermError("not_found");
      id = latest.documentId;
      wanted = latest.version;
    }
    const path = `/impound-processes/${encodeURIComponent(processId)}/documents/${encodeURIComponent(id)}`;
    snapshot = adaptJudicialTerm(await apiRequest<unknown>(wanted === undefined ? path : `${path}/versions/${wanted}`, context), id);
  } catch (error) {
    if (error instanceof JudicialTermError) throw error;
    const status = record(error)?.status;
    throw new JudicialTermError(status === 403 ? "forbidden" : status === 404 ? "not_found" : "unavailable");
  }
  if (!snapshot) throw new JudicialTermError("invalid");
  const [process, letterhead] = await Promise.all([
    getProcess(context, processId).catch(() => null),
    getIssuingLetterhead(context, processId).catch(() => null),
  ]);
  const yard = process?.yardId ? await getYard(context, process.yardId).catch(() => null) : null;
  return { snapshot, process, letterhead, yard };
}

function entryParts(iso: string | null, timeZone?: string): { readonly date: string; readonly time: string } {
  if (!iso) return { date: "", time: "" };
  const at = new Date(iso);
  return {
    date: at.toLocaleDateString("pt-BR", { timeZone, day: "2-digit", month: "2-digit", year: "numeric" }),
    time: at.toLocaleTimeString("pt-BR", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
  };
}

/** Monta a entrada da folha do molde antigo (`TermoLiberacaoFolha`), com o retrato na frente do cadastro. */
export function toJudicialReleaseTerm({ snapshot, process, letterhead, yard }: JudicialTermSource): ReleaseTerm {
  const timeZone = snapshot.timeZone ?? yard?.timezone;
  const entered = entryParts(snapshot.enteredAt, timeZone);
  const place = letterhead?.address;
  const street = [place?.street, place?.number].filter(Boolean).join(", ");
  const city = yard?.addressCity || place?.city || "";
  const state = yard?.addressState || place?.state || "";
  return {
    kind: "STANDARD",
    titleVariant: "DEFAULT",
    issuer: { legalName: letterhead?.displayName ?? "", document: letterhead?.cnpj ?? "", configured: Boolean(letterhead) },
    letterhead: {
      source: "BRANCH",
      branchId: null,
      hasLogo: false,
      address: [street, place?.district, [place?.city, place?.state].filter(Boolean).join(" - ")].filter(Boolean).join(", "),
      phone: letterhead?.phone ?? "",
      email: letterhead?.companyEmail ?? "",
    },
    vehicle: {
      enteredDate: entered.date,
      enteredTime: entered.time,
      origin: process?.originAuthority ?? "",
      removalDocumentNumber: process?.removalDocumentNumber ?? "",
      typeName: "",
      plate: snapshot.vehiclePlate,
      brand: snapshot.vehicleBrand,
      model: snapshot.vehicleModel,
      color: process?.vehicleColor ?? "",
      chassis: process?.vehicleChassis ?? "",
      renavam: process?.vehicleRenavam ?? "",
      ownerName: process?.ownerName ?? "",
      ownerDocument: "",
    },
    recipient: { name: snapshot.officerName, document: snapshot.officerFunctionalId, documentKind: "FOREIGN", phone: "" },
    yard: {
      addressLine: yard?.address || snapshot.yardName,
      neighborhood: yard?.addressNeighborhood ?? "",
      cityState: [city, state].filter(Boolean).join(" - "),
      city,
      ...(timeZone ? { timeZone } : {}),
    },
    amount: { receivedTotal: null, paidAt: null, releasedAt: snapshot.exitAt },
    charges: null,
    personalDataMasked: false,
  };
}
