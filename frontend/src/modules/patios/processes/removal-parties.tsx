import { useCallback, useEffect, useState } from "react";

import { Button, Select } from "../../../components/ui";
import { isMockMode } from "../../../config/env";
import { apiRequest, type ApiReadOptions } from "../../../services/api/client";
import { adaptGuincheirosResponse } from "../../fleet/guincheiros/guincheiros.adapter";
import "./removal-parties.css";
import { listAuthorityCredentials } from "../../registry/authority-credentials/authority-credentials.service";
import { adaptSuppliersResponse } from "../../registry/suppliers/suppliers.adapter";
import type { ProcessesApiContext } from "./processes.types";

// B-LEG-M09-06 (G-CAMPOS) — quem fez a remoção: prestador, guincheiro e credencial da autoridade. Cada lista só é pedida
// por quem pode lê-la; sem a permissão, o campo não aparece (o servidor confere de novo).
export type PartyOption = { readonly id: string; readonly name: string; readonly active: boolean };
export type TowDriverOption = PartyOption & { readonly supplierId: string | null; readonly yardId: string | null };
export type RemovalPartyIds = { readonly supplierId: string; readonly towDriverId: string; readonly authorityCredentialId: string };

export type RemovalPartyOptions = {
  readonly canSuppliers: boolean;
  readonly canTowDrivers: boolean;
  readonly canCredentials: boolean;
  readonly status: "loading" | "ready" | "error";
  readonly suppliers: readonly PartyOption[];
  readonly towDrivers: readonly TowDriverOption[];
  readonly credentials: readonly PartyOption[];
  readonly retry: () => void;
};

type Lists = Pick<RemovalPartyOptions, "suppliers" | "towDrivers" | "credentials">;
const NO_LISTS: Lists = { suppliers: [], towDrivers: [], credentials: [] };
const PAGE = 100;

/** O cadastro inteiro, de 100 em 100: uma lista cortada esconderia um prestador que existe. */
async function readAll<T>(
  path: string,
  adapt: (response: unknown) => { readonly items: readonly T[]; readonly pagination: { readonly total: number } },
  context: ProcessesApiContext,
  options: ApiReadOptions,
): Promise<T[]> {
  const items: T[] = [];
  let total = Number.POSITIVE_INFINITY;
  while (items.length < total) {
    const data = adapt(await apiRequest<unknown>(`${path}?limit=${PAGE}&offset=${items.length}`, { ...context, ...options }));
    if (data.items.length === 0) break;
    // A contagem inicial limita a leitura mesmo se entrarem cadastros durante a paginação.
    total = Math.min(total, data.pagination.total);
    items.push(...data.items);
  }
  return items;
}

const byName = (a: PartyOption, b: PartyOption) => a.name.localeCompare(b.name, "pt-BR");

export function removalPartyAccess(permissions: readonly string[]) {
  const canSuppliers = permissions.includes("suppliers:read");
  // Sem os prestadores não há como conferir de quem é o guincheiro.
  return { canSuppliers, canTowDrivers: canSuppliers && permissions.includes("tow_drivers:read"), canCredentials: permissions.includes("authority_credentials:manage") };
}

/** `credentials` pede também a lista de credenciais (formulários); `enabled` falso não faz pedido nenhum. */
export function useRemovalPartyOptions(
  context: ProcessesApiContext,
  permissions: readonly string[],
  { enabled = true, credentials = false }: { readonly enabled?: boolean; readonly credentials?: boolean } = {},
): RemovalPartyOptions {
  const access = removalPartyAccess(permissions);
  const { canSuppliers, canTowDrivers } = access;
  const canCredentials = credentials && access.canCredentials;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ readonly status: RemovalPartyOptions["status"]; readonly lists: Lists }>({ status: "loading", lists: NO_LISTS });

  useEffect(() => {
    if (!enabled || (!canSuppliers && !canCredentials)) return undefined;
    if (isMockMode()) {
      setState({ status: "ready", lists: NO_LISTS });
      return undefined;
    }
    const controller = new AbortController();
    const options: ApiReadOptions = { signal: controller.signal, suppressScreenRefusal: true };
    setState({ status: "loading", lists: NO_LISTS });
    void Promise.all([
      canSuppliers ? readAll("/suppliers", adaptSuppliersResponse, context, options) : [],
      canTowDrivers ? readAll("/tow-drivers", adaptGuincheirosResponse, context, options) : [],
      canCredentials ? listAuthorityCredentials(context) : [],
    ]).then(
      ([suppliers, towDrivers, items]) => {
        if (controller.signal.aborted) return;
        setState({
          status: "ready",
          lists: {
            suppliers: suppliers.map((item) => ({ id: item.id, name: item.name, active: item.isActive })).sort(byName),
            towDrivers: towDrivers.map((item) => ({ id: item.id, name: item.fullName ?? "Sem nome", active: item.isActive, supplierId: item.supplierId, yardId: item.yardId ?? null })).sort(byName),
            credentials: items.map((item) => ({ id: item.id, name: [item.authorityName, item.agentName ?? item.username].filter(Boolean).join(" · "), active: item.status === "ACTIVE" })).sort(byName),
          },
        });
      },
      () => { if (!controller.signal.aborted) setState({ status: "error", lists: NO_LISTS }); },
    );
    return () => controller.abort();
  }, [attempt, canCredentials, canSuppliers, canTowDrivers, context, enabled]);

  return { canSuppliers, canTowDrivers, canCredentials, status: state.status, ...state.lists, retry: useCallback(() => setAttempt((value) => value + 1), []) };
}

/** Trocar o prestador solta o guincheiro que não é dele; escolher o guincheiro já traz o prestador dele. */
export function withSupplier<T extends { readonly supplierId: string; readonly towDriverId: string }>(current: T, supplierId: string, towDrivers: readonly TowDriverOption[]): T {
  const keeps = supplierId !== "" && towDrivers.find((driver) => driver.id === current.towDriverId)?.supplierId === supplierId;
  return { ...current, supplierId, towDriverId: keeps ? current.towDriverId : "" };
}
export function withTowDriver<T extends { readonly supplierId: string; readonly towDriverId: string }>(current: T, towDriverId: string, towDrivers: readonly TowDriverOption[]): T {
  return { ...current, towDriverId, supplierId: towDrivers.find((driver) => driver.id === towDriverId)?.supplierId ?? current.supplierId };
}

/** Guincheiro sem pátio informado (cadastro antigo) serve em qualquer um. */
export const servesYard = (driver: TowDriverOption, yardId: string): boolean => !yardId || driver.yardId === null || driver.yardId === yardId;

export function withYard<T extends { readonly towDriverId: string }>(current: T, yardId: string, towDrivers: readonly TowDriverOption[]): T {
  const driver = towDrivers.find((item) => item.id === current.towDriverId);
  return driver && !servesYard(driver, yardId) ? { ...current, towDriverId: "" } : current;
}

/**
 * Correção sem acesso à lista de guincheiros: o gravado não aparece, e não pode mudar sem a pessoa ver. Trocado o prestador, o
 * gravado deixa de valer e a tela pede a decisão.
 */
export const hiddenTowDriverToDecide = (value: RemovalPartyIds, saved: RemovalPartyIds | undefined, options: Pick<RemovalPartyOptions, "canTowDrivers">): boolean =>
  !options.canTowDrivers && Boolean(saved?.towDriverId) && value.supplierId !== saved?.supplierId;

export const towDriversOf = (towDrivers: readonly TowDriverOption[], supplierId: string): readonly TowDriverOption[] =>
  supplierId ? towDrivers.filter((driver) => driver.supplierId === supplierId) : towDrivers;

export const partyName = (options: readonly PartyOption[], id: string | null | undefined): string | null =>
  options.find((option) => option.id === id)?.name ?? null;

/** Quem fez a remoção, para a ficha: só o que a pessoa pode ler. */
export function removalPartyNames(process: { readonly supplierId?: string | null; readonly towDriverId?: string | null }, options: RemovalPartyOptions): { label: string; name: string }[] {
  const shown = (items: readonly PartyOption[], id: string) =>
    partyName(items, id) ?? (options.status === "loading" ? "Carregando…" : options.status === "error" ? "Não foi possível carregar" : "Fora da lista que você consulta");
  return [
    ...(options.canSuppliers && process.supplierId ? [{ label: "Prestador", name: shown(options.suppliers, process.supplierId) }] : []),
    ...(options.canTowDrivers && process.towDriverId ? [{ label: "Guincheiro", name: shown(options.towDrivers, process.towDriverId) }] : []),
  ];
}

/** Os três campos da remoção nos formulários do processo. Cadastro inativo só aparece se já era o gravado. */
export function RemovalPartyFields({ value, saved, options, errors = {}, yardId = "", onChange }: {
  readonly value: RemovalPartyIds;
  /** O que já está gravado no processo (correção); na abertura não há. */
  readonly saved?: RemovalPartyIds;
  readonly options: RemovalPartyOptions;
  readonly errors?: Partial<Record<keyof RemovalPartyIds, string>>;
  /** Pátio da entrada: a lista de guincheiros traz só os que atendem nele. */
  readonly yardId?: string;
  readonly onChange: (next: RemovalPartyIds) => void;
}) {
  const field = (key: keyof RemovalPartyIds, label: string, empty: string, items: readonly PartyOption[], change: (id: string) => void) => {
    const usable = items.filter((item) => item.active || item.id === saved?.[key]);
    const current = value[key];
    return (
      <div>
        <Select label={label} value={current} disabled={options.status !== "ready"} aria-invalid={errors[key] ? true : undefined} onChange={(event) => change(event.target.value)}>
          <option value="">{options.status === "loading" ? "Carregando…" : options.status === "error" ? "Lista indisponível" : empty}</option>
          {options.status === "ready" && current && !usable.some((item) => item.id === current) ? <option value={current}>Gravado, fora da sua lista</option> : null}
          {usable.map((item) => <option key={item.id} value={item.id}>{item.active ? item.name : `${item.name} (inativo)`}</option>)}
        </Select>
        {errors[key] ? <small className="form-error" role="alert">{errors[key]}</small> : null}
      </div>
    );
  };
  if (!options.canSuppliers && !options.canCredentials) return null;
  const decideHidden = hiddenTowDriverToDecide(value, saved, options);
  const released = Boolean(saved?.towDriverId) && !value.towDriverId && value.supplierId !== saved?.supplierId;
  const changeSupplier = (id: string) => onChange(options.canTowDrivers
    ? withSupplier(value, id, options.towDrivers)
    // Voltar ao prestador gravado devolve o guincheiro gravado.
    : { ...value, supplierId: id, towDriverId: id === saved?.supplierId ? saved.towDriverId : value.towDriverId });
  return (
    <>
      {options.canSuppliers ? field("supplierId", "Prestador", "Sem prestador", options.suppliers, changeSupplier) : null}
      {options.canTowDrivers ? field("towDriverId", "Guincheiro", "Sem guincheiro", towDriversOf(options.towDrivers, value.supplierId).filter((driver) => servesYard(driver, yardId)), (id) => onChange(withTowDriver(value, id, options.towDrivers))) : null}
      {decideHidden ? (
        <div>
          <Select label="Guincheiro" value={value.towDriverId} aria-invalid={errors.towDriverId ? true : undefined} onChange={(event) => onChange({ ...value, towDriverId: event.target.value })}>
            <option value="">Sem guincheiro</option>
            <option value={saved!.towDriverId}>Guincheiro gravado</option>
          </Select>
          {errors.towDriverId ? <small className="form-error" role="alert">{errors.towDriverId}</small> : null}
        </div>
      ) : null}
      {decideHidden && !released ? <div role="status" className="removal-party-note">O guincheiro gravado é do prestador anterior. Escolha Sem guincheiro para retirá-lo, ou volte ao prestador anterior.</div> : null}
      {released ? <div role="status" className="removal-party-note">O guincheiro gravado é do prestador anterior e sai deste processo ao salvar.</div> : null}
      {options.canCredentials ? field("authorityCredentialId", "Credencial da autoridade", "Sem credencial", options.credentials, (id) => onChange({ ...value, authorityCredentialId: id })) : null}
      {options.status === "error" ? (
        <div role="alert" className="removal-party-note">
          As listas de quem fez a remoção não carregaram. <Button type="button" size="sm" variant="ghost" onClick={options.retry}>Tentar de novo</Button>
        </div>
      ) : null}
    </>
  );
}
