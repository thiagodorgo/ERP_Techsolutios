import { hasRemovalLocation, isRemovalTextBlank } from "../../../../../src/modules/authority/authority-removal-text";
import { ApiError } from "../../../services/api/client";
import type {
  JoinedContent,
  PendingField,
  RemovalContent,
  RemovalDetail,
  RemovalItem,
  RemovalOptions,
  RemovalPage,
  RemovalStatus,
  TriageForm,
  TriagePatch,
} from "./requests.types";

const STATUSES: readonly RemovalStatus[] = ["OPEN", "RECEIVED", "DISPATCHED", "CANCELLED"];
const PENDING: readonly PendingField[] = ["owner_name", "plate", "vehicle_model", "vehicle_color", "yard", "service", "location"];

export const STATUS_LABELS: Readonly<Record<RemovalStatus, string>> = {
  OPEN: "Em análise",
  RECEIVED: "Aceito",
  DISPATCHED: "Guincho enviado",
  CANCELLED: "Cancelado",
};

export const PENDING_LABELS: Readonly<Record<PendingField, string>> = {
  owner_name: "Proprietário",
  plate: "Placa",
  vehicle_model: "Modelo",
  vehicle_color: "Cor",
  yard: "Pátio",
  service: "Serviço",
  location: "Local",
};

/** Campos obrigatórios sem alternativas, na ordem do formulário. */
export const REQUIRED_FIELDS: ReadonlyArray<{ readonly key: keyof TriageForm; readonly pending: PendingField }> = [
  { key: "yardId", pending: "yard" },
  { key: "serviceCatalogId", pending: "service" },
  { key: "plate", pending: "plate" },
  { key: "ownerName", pending: "owner_name" },
  { key: "vehicleModel", pending: "vehicle_model" },
  { key: "vehicleColor", pending: "vehicle_color" },
];

/** Rótulos dos campos que o órgão escreveu. Chave desconhecida não vira texto técnico: fica de fora. */
export const CONTENT_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["plate", "Placa"],
  ["ownerName", "Proprietário"],
  ["vehicleKind", "Tipo de veículo"],
  ["vehicleMake", "Fabricante"],
  ["vehicleModel", "Modelo"],
  ["vehicleColor", "Cor"],
  ["vehicleNote", "Observação do veículo"],
  ["vehicle", "Veículo"],
  ["quantity", "Quantidade"],
  ["address", "Endereço"],
  ["city", "Cidade"],
  ["state", "UF"],
  ["freeText", "Observação"],
  ["legalBasis", "Fundamento legal"],
  ["occurrenceType", "Ocorrência"],
  ["towType", "Tipo de remoção"],
];

export function contentEntries(content: RemovalContent): ReadonlyArray<{ readonly label: string; readonly value: string; readonly truncated: boolean }> {
  return CONTENT_LABELS.flatMap(([key, label]) => {
    const value = content.fields[key]?.trim();
    return value ? [{ label, value, truncated: content.truncatedFields.includes(key) }] : [];
  });
}

export function formOf(detail: RemovalDetail, options: RemovalOptions | null): TriageForm {
  // Pátio ou serviço gravado que deixou de valer não está na lista: o campo fica vazio para a pessoa escolher outro.
  const known = (list: ReadonlyArray<{ id: string }> | undefined, id: string | null) => (id && (!list || list.some((item) => item.id === id)) ? id : "");
  return {
    yardId: known(options?.yards, detail.yardId),
    serviceCatalogId: known(options?.services, detail.serviceCatalogId),
    ownerName: detail.ownerName ?? "",
    plate: detail.plate ?? "",
    vehicleModel: detail.vehicleModel ?? "",
    vehicleColor: detail.vehicleColor ?? "",
    address: detail.address ?? "",
    city: detail.city ?? "",
    state: detail.state ?? "",
  };
}

export function missingIn(
  form: TriageForm,
  location: Pick<RemovalDetail, "locationNote" | "latitude" | "longitude">,
): readonly PendingField[] {
  const missing = REQUIRED_FIELDS.filter((field) => isRemovalTextBlank(form[field.key])).map((field) => field.pending);
  if (!hasRemovalLocation(form.address, location.locationNote, location.latitude, location.longitude)) missing.push("location");
  return missing;
}

/** Só o que mudou: ausente não mexe, `null` esvazia. `null` = nada mudou. */
export function triagePatch(base: TriageForm, form: TriageForm, expectedUpdatedAt: string): TriagePatch | null {
  const changes: Record<string, string | null> = {};
  for (const key of Object.keys(form) as Array<keyof TriageForm>) {
    const next = form[key].trim();
    if (next !== base[key].trim()) changes[key] = isRemovalTextBlank(next) ? null : next;
  }
  return Object.keys(changes).length === 0 ? null : { expectedUpdatedAt, ...changes };
}

const REASON_MESSAGES: Readonly<Record<string, string>> = {
  request_changed: "Este pedido mudou enquanto você trabalhava nele. Os dados foram recarregados e o que você digitou foi mantido. Confira e salve de novo.",
  call_already_received: "Este pedido já foi aceito por outra pessoa.",
  call_has_work_order: "Este pedido já tem ordem de serviço: os dados não podem mais ser alterados aqui.",
  open_request_same_plate: "Já existe outro pedido em aberto para esta placa. Junte os dois pedidos ou confira a placa.",
  triage_incomplete: "Ainda faltam dados para aceitar o pedido. Confira os campos destacados.",
  merge_same_call: "Escolha um pedido diferente deste.",
  merge_plate_mismatch: "Os dois pedidos são de placas diferentes e não podem ser juntados.",
  authority_removal_not_found: "Este pedido não está mais disponível para você.",
  yard_not_found: "O pátio escolhido não está disponível. Escolha outro.",
  yard_not_available: "O pátio escolhido não está disponível. Escolha outro.",
  yard_required: "Escolha o pátio responsável.",
  service_not_found: "O serviço escolhido não está disponível para remoção. Escolha outro.",
  plate_invalid: "A placa não está num formato válido.",
  state_invalid: "A UF deve ter duas letras.",
  ownerName_too_long: "O nome do proprietário é longo demais.",
  vehicleModel_too_long: "O modelo é longo demais.",
  vehicleColor_too_long: "A cor é longa demais.",
  address_too_long: "O endereço é longo demais.",
  city_too_long: "O nome da cidade é longo demais.",
  work_order_create_busy: "Outra pessoa está mudando o pátio ou o acesso. Nada foi gravado; tente de novo.",
  scope_resolution_failed: "Não foi possível conferir os seus pátios agora. Tente de novo.",
  queue_scope_unavailable: "Não foi possível conferir os seus pátios agora. Tente de novo.",
  removal_queue_unavailable: "Os pedidos das autoridades estão indisponíveis no momento.",
};

export function reasonOf(error: unknown): string | undefined {
  return error instanceof ApiError ? error.reason : undefined;
}

/** Toda recusa do servidor vira texto claro; o código nunca aparece. */
export function actionMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "Sem resposta do servidor. Confira o pedido antes de repetir a ação.";
  const known = error.reason ? REASON_MESSAGES[error.reason] : undefined;
  if (known) return known;
  if (error.status === 401 || error.status === 403) return "O seu acesso não permite esta ação. Peça ao administrador.";
  if (error.status >= 500) return "O servidor falhou. Confira o pedido antes de repetir a ação.";
  return "O servidor recusou a ação. Confira os dados e tente de novo.";
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Distância em km, como o servidor gravou (uma casa). Sem valor = travessão. */
export function kmText(km: number | null): string {
  return km === null ? "—" : `${km.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} km`;
}

export function adaptItem(input: unknown): RemovalItem | null {
  const row = record(input);
  const id = text(row.id);
  if (!id) return null;
  const status = STATUSES.find((item) => item === row.status) ?? "OPEN";
  return {
    id,
    plate: text(row.plate),
    ownerName: text(row.ownerName),
    vehicleModel: text(row.vehicleModel),
    vehicleColor: text(row.vehicleColor),
    status,
    pendingFields: list(row.pendingFields).filter((field): field is PendingField => PENDING.includes(field as PendingField)),
    hasNewInfo: row.hasNewInfo === true,
    joinedCount: num(row.joinedCount) ?? 0,
    requestedAt: text(row.requestedAt) ?? "",
    receivedAt: text(row.receivedAt),
    updatedAt: text(row.updatedAt) ?? "",
    authorityName: text(row.authorityName),
    authorityUnitName: text(row.authorityUnitName),
    towType: text(row.towType),
    occurrenceType: text(row.occurrenceType),
    city: text(row.city),
    state: text(row.state),
    address: text(row.address),
    vehicleQuantity: num(row.vehicleQuantity),
    workOrderId: text(row.workOrderId),
    yardId: text(row.yardId),
    yardName: text(row.yardName),
    towKmToDelivery: num(text(row.towKmToDelivery) === null ? null : Number(row.towKmToDelivery)),
  };
}

export function adaptPage(response: unknown): RemovalPage {
  const envelope = record(response);
  const items = list(envelope.data).flatMap((row) => adaptItem(row) ?? []);
  return { items, total: num(record(envelope.pagination).total) ?? items.length };
}

function adaptContent(input: unknown): RemovalContent {
  const source = record(input);
  return {
    fields: Object.fromEntries(Object.entries(record(source.fields)).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    truncatedFields: list(source.truncatedFields).filter((name): name is string => typeof name === "string"),
  };
}

export function adaptDetail(response: unknown): RemovalDetail {
  const data = record(record(response).data);
  const item = adaptItem(data);
  if (!item) throw new Error("detalhe sem pedido");
  const requester = record(data.requester);
  const joined: JoinedContent[] = list(data.joined).map((entry, index) => ({
    ...adaptContent(entry),
    id: text(record(entry).id) ?? `juntado-${index}`,
    receivedAt: text(record(entry).receivedAt),
    authorityName: text(record(entry).authorityName),
  }));
  return {
    ...item,
    locationNote: text(data.locationNote),
    legalBasis: text(data.legalBasis),
    latitude: num(data.latitude),
    longitude: num(data.longitude),
    serviceCatalogId: text(data.serviceCatalogId),
    serviceName: text(data.serviceName),
    mergedIntoId: text(data.mergedIntoId),
    requester: { authorityName: text(requester.authorityName), agentName: text(requester.agentName), registrationNumber: text(requester.registrationNumber) },
    original: data.original ? adaptContent(data.original) : null,
    joined,
    joinedHiddenCount: num(data.joinedHiddenCount) ?? 0,
  };
}

export function adaptOptions(response: unknown): RemovalOptions {
  const data = record(record(response).data);
  const named = (value: unknown) =>
    list(value).flatMap((entry) => {
      const id = text(record(entry).id);
      const name = text(record(entry).name);
      return id && name ? [{ id, name }] : [];
    });
  return { yards: named(data.yards), services: named(data.services) };
}
