import { createHash } from "node:crypto";

import { normalizePlateKey } from "../portal-shared/index.js";
import { isRemovalTextBlank } from "./authority-removal-text.js";
import { AuthorityPortalBadRequestError } from "./authority-portal.validators.js";

// Ω5P PR-18b — leitor do corpo de POST /portal/v1/authority/removals. O pedido do policial NUNCA é recusado pelo conteúdo
// (decisoes-dono.md:3034): cada campo sai como valor válido ou ausente, e o que ele escreveu fica inteiro em `rawInput`,
// para a triagem completar. Só o corpo que não é um objeto responde 400. A placa é NORMALIZADA (maiúsculas +
// alfanumérico), a mesma chave da partial-unique (tenant, plate) WHERE OPEN. credentialId/authority_name/tenant/
// service_catalog/requestedAt do corpo são IGNORADOS (o serviço usa a SESSÃO + resolução server-side — anti-spoof).

const PLATE_MIN = 5;
const PLATE_MAX = 10; // BR = 7; folga para formatos vizinhos, sem aceitar lixo
const LEGAL_BASIS_MAX = 240;
const LOCATION_MAX = 500;
const TOW_TYPE_MAX = 30;
const OCCURRENCE_TYPE_MAX = 30;
const CITY_MAX = 80;
const OWNER_NAME_MAX = 160;
const VEHICLE_KIND_MAX = 40;
const VEHICLE_MAKE_MAX = 40;
const VEHICLE_MODEL_MAX = 30;
const VEHICLE_COLOR_MAX = 30;
const VEHICLE_NOTE_MAX = 500;
const CLIENT_ACTION_ID_MAX = 100;
const RAW_FIELD_MAX = 4000;

const YARD_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const STATE_RE = /^[A-Z]{2}$/;
// O banco não guarda o caractere nulo nem metade de um par UTF-16: os dois saem antes de qualquer gravação.
// eslint-disable-next-line no-control-regex
const UNSTORABLE_RE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export type VehicleDetail = {
  readonly kind?: string;
  readonly make?: string;
  readonly model?: string;
  readonly note?: string;
};

// O que o órgão escreveu, campo a campo. `truncated` nomeia o campo que passou do limite e foi cortado.
export type RemovalRawInput = {
  readonly fields: Readonly<Record<string, string>>;
  readonly truncated: readonly string[];
  readonly hash: string; // do conteúdo inteiro, sem o clientActionId: diz se um reenvio trouxe algo diferente
  readonly clientActionId?: string | null; // metadado do envio, não entra no hash nem substitui a chave única
};

export type RemovalRequestBody = {
  readonly plate?: string; // normalizada; ausente = não informada ou fora do formato
  readonly ownerName?: string;
  readonly legalBasis?: string;
  readonly locationNote?: string;
  readonly address?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly towType?: string;
  readonly occurrenceType?: string;
  readonly city?: string;
  readonly state?: string;
  readonly vehicleQuantity?: number;
  readonly vehicleDetail?: VehicleDetail;
  readonly vehicleModel?: string;
  readonly vehicleColor?: string;
  readonly clientActionId?: string;
  readonly requestedLinkedYardId?: string;
  readonly rawInput?: RemovalRawInput;
};

export function stripUnstorableText(value: string): string {
  return value.replace(UNSTORABLE_RE, "");
}

// A MESMA leitura da placa na entrada e na triagem: fora do formato, ausente.
export function readRemovalPlate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const plate = normalizePlateKey(stripUnstorableText(value));
  return plate.length < PLATE_MIN || plate.length > PLATE_MAX ? undefined : plate;
}

function readText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = stripUnstorableText(value).trim();
  return text.length === 0 || text.length > max ? undefined : text;
}

function readTriageText(value: unknown, max: number): string | undefined {
  const text = readText(value, max);
  return isRemovalTextBlank(text) ? undefined : text;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

// Par lat/lng: número finito nas faixas. Faltando um, ou fora da faixa, o par inteiro fica ausente.
function readCoordinates(lat: unknown, lng: unknown): { readonly latitude: number; readonly longitude: number } | undefined {
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return undefined;
  return { latitude: lat, longitude: lng };
}

// Local do bem (art.14 do Termo): `location` string, `location{address}`, `location{lat,lng}` ou `freeText`. O NOTE junta tudo
// (location_note é TEXT, sem corte) e `address` + `latitude`/`longitude` vão para as colunas próprias.
function readLocation(body: Record<string, unknown>): Pick<RemovalRequestBody, "address" | "latitude" | "longitude" | "locationNote"> {
  const record = asRecord(body.location);
  const written = readTriageText(record ? record.address : body.location, LOCATION_MAX);
  const coordinates = record ? readCoordinates(record.lat ?? record.latitude, record.lng ?? record.longitude) : undefined;
  const free = readTriageText(body.freeText, LOCATION_MAX);
  const note = [
    written,
    coordinates ? `(${coordinates.latitude.toFixed(5)}, ${coordinates.longitude.toFixed(5)})` : undefined,
    free,
  ].filter((part): part is string => part !== undefined).join(" ");
  return {
    address: written ?? free,
    latitude: coordinates?.latitude,
    longitude: coordinates?.longitude,
    locationNote: note.length === 0 ? undefined : note,
  };
}

function readState(value: unknown): string | undefined {
  const text = readText(value, 10);
  return text && STATE_RE.test(text) ? text : undefined;
}

function readQuantity(value: unknown): number | undefined {
  const raw = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : NaN;
  return Number.isInteger(raw) && raw >= 1 && raw <= 20 ? raw : undefined;
}

function readVehicle(vehicle: Record<string, unknown> | undefined): VehicleDetail | undefined {
  if (!vehicle) return undefined;
  const kind = readText(vehicle.kind, VEHICLE_KIND_MAX);
  const make = readText(vehicle.make, VEHICLE_MAKE_MAX);
  const model = readTriageText(vehicle.model, VEHICLE_MODEL_MAX);
  const note = readText(vehicle.note, VEHICLE_NOTE_MAX);
  if (kind === undefined && make === undefined && model === undefined && note === undefined) return undefined;
  return { kind, make, model, note };
}

function readRawInput(body: Record<string, unknown>): RemovalRawInput {
  const location = asRecord(body.location);
  const vehicle = asRecord(body.vehicle);
  const received: Record<string, unknown> = {
    plate: body.plate,
    ownerName: body.ownerName,
    legalBasis: body.legalBasis ?? body.reason,
    ...(location
      ? { address: location.address, latitude: location.lat ?? location.latitude, longitude: location.lng ?? location.longitude }
      : { address: body.location }),
    freeText: body.freeText,
    towType: body.towType,
    occurrenceType: body.occurrenceType,
    city: body.city,
    state: body.state,
    quantity: body.quantity,
    yardId: body.yardId,
    ...(vehicle
      ? { vehicleKind: vehicle.kind, vehicleMake: vehicle.make, vehicleModel: vehicle.model, vehicleColor: vehicle.color, vehicleNote: vehicle.note }
      : { vehicle: body.vehicle }),
  };
  const fields: Record<string, string> = {};
  const truncated: string[] = [];
  const whole: Array<readonly [string, string]> = [];
  for (const [name, value] of Object.entries(received)) {
    if (value === undefined || value === null) continue;
    const text = stripUnstorableText(typeof value === "string" ? value : JSON.stringify(value));
    if (text.trim() === "") continue;
    whole.push([name, text]);
    if (text.length > RAW_FIELD_MAX) truncated.push(name);
    fields[name] = stripUnstorableText(text.slice(0, RAW_FIELD_MAX));
  }
  return { fields, truncated, hash: createHash("sha256").update(JSON.stringify(whole)).digest("hex") };
}

export function parseRemovalRequest(input: unknown): RemovalRequestBody {
  const body = asRecord(input);
  if (!body) throw new AuthorityPortalBadRequestError();
  const vehicle = asRecord(body.vehicle);
  return {
    plate: readRemovalPlate(body.plate), // TRI:m-01
    ownerName: readTriageText(body.ownerName, OWNER_NAME_MAX),
    legalBasis: readText(body.legalBasis ?? body.reason, LEGAL_BASIS_MAX), // legalBasis OU reason (fundamento do art.14)
    ...readLocation(body),
    towType: readText(body.towType, TOW_TYPE_MAX),
    occurrenceType: readText(body.occurrenceType, OCCURRENCE_TYPE_MAX),
    city: readText(body.city, CITY_MAX),
    state: readState(body.state),
    vehicleQuantity: readQuantity(body.quantity),
    vehicleDetail: readVehicle(vehicle),
    vehicleModel: readTriageText(vehicle?.model, VEHICLE_MODEL_MAX),
    vehicleColor: readTriageText(vehicle?.color, VEHICLE_COLOR_MAX),
    clientActionId: readText(body.clientActionId, CLIENT_ACTION_ID_MAX),
    ...(typeof body.yardId === "string" && YARD_UUID.test(body.yardId) ? { requestedLinkedYardId: body.yardId.toLowerCase() } : {}),
    rawInput: readRawInput(body),
  };
}
