import { normalizePlateKey } from "../portal-shared/index.js";
import { AuthorityPortalBadRequestError } from "./authority-portal.validators.js";

// Ω5P PR-18b — validador do corpo de POST /portal/v1/authority/removals. Erro de FORMATO é genérico (400
// BAD_REQUEST) — independe da sessão/credencial, não é oráculo. Limites apertados (corpo minúsculo). A placa é
// NORMALIZADA (maiúsculas + alfanumérico) → é a MESMA chave anti-spam da partial-unique (tenant, plate) WHERE OPEN.
// credentialId/authority_name/tenant/service_catalog/requestedAt do corpo são IGNORADOS aqui (o serviço usa a SESSÃO +
// resolução server-side — anti-spoof). B-LEG-M09-04a: contrato completo E-204 (tudo opcional exceto plate).

const PLATE_MIN = 5;
const PLATE_MAX = 10; // BR = 7; folga para formatos vizinhos, sem aceitar lixo
const LEGAL_BASIS_MAX = 240;
const LOCATION_MAX = 500;
// B-LEG-M09-04a — limites do contrato E-204 (campos opcionais; acima do teto → 400 genérico).
const TOW_TYPE_MAX = 30;
const OCCURRENCE_TYPE_MAX = 30;
const CITY_MAX = 80;
const VEHICLE_KIND_MAX = 40;
const VEHICLE_MAKE_MAX = 40;
const VEHICLE_MODEL_MAX = 30;
const VEHICLE_NOTE_MAX = 500;

const STATE_RE = /^[A-Z]{2}$/;

export type VehicleDetail = {
  readonly kind?: string;
  readonly make?: string;
  readonly model?: string;
  readonly note?: string;
};

export type ParsedLocation = {
  readonly address: string | undefined;
  readonly latitude: number | undefined;
  readonly longitude: number | undefined;
  readonly locationNote: string | undefined;
};

export type RemovalRequestBody = {
  readonly plate: string; // normalizada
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
};

function optionalTrimmed(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new AuthorityPortalBadRequestError();
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > max) throw new AuthorityPortalBadRequestError();
  return trimmed;
}

// B-LEG-M09-04a — par lat/lng (ou latitude/longitude): número finito nas faixas lat ∈ [-90,90], lng ∈ [-180,180].
// Ausência dos dois → undefined; só um presente, não-número ou fora da faixa → 400 genérico.
function parseCoordinates(lat: unknown, lng: unknown): { readonly latitude: number; readonly longitude: number } | undefined {
  if (lat === undefined && lng === undefined) return undefined;
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new AuthorityPortalBadRequestError();
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) throw new AuthorityPortalBadRequestError();
  return { latitude: lat, longitude: lng };
}

// Local do bem (art.14 do Termo): aceita `location` string, `location{address}` estruturado, `location{lat,lng}`
// ou `freeText`. Mantém o NOTE curto colapsado (retrocompat) E extrai `address` + `latitude`/`longitude` numéricos
// (§2.8: sem PII exigida do proprietário). Coordenada deixa de ser SÓ texto (A-02): a coluna numérica é a fonte.
function parseLocation(body: Record<string, unknown>): ParsedLocation {
  const location = body.location;
  const parts: string[] = [];
  let address: string | undefined;
  let latitude: number | undefined;
  let longitude: number | undefined;

  if (typeof location === "string") {
    const note = optionalTrimmed(location, LOCATION_MAX);
    if (note) {
      parts.push(note);
      address = note;
    }
  } else if (location && typeof location === "object" && !Array.isArray(location)) {
    const record = location as Record<string, unknown>;
    const parsedAddress = optionalTrimmed(record.address, LOCATION_MAX);
    if (parsedAddress) {
      parts.push(parsedAddress);
      address = parsedAddress;
    }
    const lat = record.lat ?? record.latitude;
    const lng = record.lng ?? record.longitude;
    const coordinates = parseCoordinates(lat, lng);
    if (coordinates) {
      latitude = coordinates.latitude;
      longitude = coordinates.longitude;
      parts.push(`(${latitude.toFixed(5)}, ${longitude.toFixed(5)})`);
    }
  }

  const free = optionalTrimmed(body.freeText, LOCATION_MAX);
  if (free) {
    parts.push(free);
    address ??= free;
  }

  const note = parts.join(" ").trim();
  return {
    address,
    latitude,
    longitude,
    // B-LEG-M09-04b R2.6 — NÃO truncar: location_note é TEXT sem CHECK e recebe a concatenação INTEIRA
    // (endereço ≤500 + coordenada + freeText ≤500 ≈ 1030 chars). O antigo slice perdia o fim do freeText.
    locationNote: note.length === 0 ? undefined : note,
  };
}

function parseState(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new AuthorityPortalBadRequestError();
  const trimmed = value.trim();
  if (!STATE_RE.test(trimmed)) throw new AuthorityPortalBadRequestError();
  return trimmed;
}

function parseVehicleQuantity(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : NaN;
  if (!Number.isInteger(raw) || raw < 1 || raw > 20) throw new AuthorityPortalBadRequestError();
  return raw;
}

function parseVehicle(value: unknown): VehicleDetail | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new AuthorityPortalBadRequestError();
  const record = value as Record<string, unknown>;
  const kind = optionalTrimmed(record.kind, VEHICLE_KIND_MAX);
  const make = optionalTrimmed(record.make, VEHICLE_MAKE_MAX);
  const model = optionalTrimmed(record.model, VEHICLE_MODEL_MAX);
  const note = optionalTrimmed(record.note, VEHICLE_NOTE_MAX);
  if (kind === undefined && make === undefined && model === undefined && note === undefined) return undefined;
  return { kind, make, model, note };
}

export function parseRemovalRequest(body: Record<string, unknown>): RemovalRequestBody {
  const rawPlate = body.plate;
  if (typeof rawPlate !== "string") throw new AuthorityPortalBadRequestError();
  const plate = normalizePlateKey(rawPlate);
  if (plate.length < PLATE_MIN || plate.length > PLATE_MAX) throw new AuthorityPortalBadRequestError();
  // legalBasis OU reason (fundamento do art.14); ambos opcionais.
  const legalBasis = optionalTrimmed(body.legalBasis ?? body.reason, LEGAL_BASIS_MAX);
  const parsedLocation = parseLocation(body);
  const towType = optionalTrimmed(body.towType, TOW_TYPE_MAX);
  const occurrenceType = optionalTrimmed(body.occurrenceType, OCCURRENCE_TYPE_MAX);
  const city = optionalTrimmed(body.city, CITY_MAX);
  const state = parseState(body.state);
  const vehicleQuantity = parseVehicleQuantity(body.quantity);
  const vehicleDetail = parseVehicle(body.vehicle);
  return {
    plate,
    legalBasis,
    locationNote: parsedLocation.locationNote,
    address: parsedLocation.address,
    latitude: parsedLocation.latitude,
    longitude: parsedLocation.longitude,
    towType,
    occurrenceType,
    city,
    state,
    vehicleQuantity,
    vehicleDetail,
  };
}
