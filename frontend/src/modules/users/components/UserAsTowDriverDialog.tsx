import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";

import { DENSE_LIST_FETCH_LIMIT } from "../../../components/dense-list";
import { Alert, Button, Input, Modal, Select } from "../../../components/ui";
import { ApiError, type ApiReadOptions } from "../../../services/api/client";
import { linkUserAsGuincheiro } from "../../fleet/guincheiros/guincheiros.service";
import { readReboquesCatalog } from "../../fleet/reboques/reboques.service";
import { getProviderVehicleKindLabel } from "../../fleet/reboques/reboques.types";
import { readYardsCatalog } from "../../patios/yards/yards.service";
import { readSuppliersCatalog } from "../../registry/suppliers/suppliers.service";
import { useTowDriverRead } from "../user-as-tow-driver-access";
import type { User, UsersApiContext } from "../users.types";

// B-LEG-M09-06d — "Usar como guincheiro". Pop-up em PAISAGEM: campos em colunas, botões à vista sem rolar. Nome,
// prestador e pátio são obrigatórios; o equipamento usual é opcional e só do prestador escolhido. Nada é inferido.
const fields: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "var(--space-16)", alignItems: "start" };

const readSuppliers = (context: UsersApiContext, options: ApiReadOptions) =>
  readSuppliersCatalog(context, { limit: DENSE_LIST_FETCH_LIMIT }, options);
const readYards = (context: UsersApiContext, options: ApiReadOptions) =>
  readYardsCatalog(context, { limit: DENSE_LIST_FETCH_LIMIT }, options);
const readEquipment = (context: UsersApiContext, options: ApiReadOptions) =>
  readReboquesCatalog(context, { isActive: true, limit: DENSE_LIST_FETCH_LIMIT }, options);

const REFUSAL_BY_REASON: Readonly<Record<string, string>> = {
  missing_required_fields: "Preencha o nome completo, o prestador e o pátio.",
  user_inactive: "O acesso deste usuário está inativo. Reative o acesso antes de usar como guincheiro.",
  user_already_linked: "Este usuário já está ligado a um guincheiro de outro prestador. Confira em Guincheiros.",
  user_not_found: "Este usuário não foi encontrado nesta organização. Feche e atualize a lista.",
  yard_not_found: "O pátio escolhido não existe ou não faz parte do seu alcance. Escolha outro pátio.",
  supplier_mismatch: "O equipamento escolhido é de outro prestador. Escolha um equipamento do mesmo prestador.",
  vehicle_not_found: "O equipamento escolhido não foi encontrado. Escolha outro ou deixe em branco.",
  branch_scope_forbidden: "Só quem vê a empresa inteira pode usar um usuário como guincheiro. O seu acesso é limitado a uma filial.",
};

function refusalText(failure: unknown): string {
  if (failure instanceof ApiError) {
    const known = failure.reason ? REFUSAL_BY_REASON[failure.reason] : undefined;
    if (known) return known;
    if (failure.status === 403) return "O seu acesso não permite cadastrar guincheiro. Peça ao administrador.";
  }
  return "Não foi possível cadastrar o guincheiro. Confira a conexão e tente novamente.";
}

function UnavailableCatalog({ id, label, retry }: { id: string; label: string; retry: () => void }) {
  return (
    <div>
      <Select id={id} label={label} disabled>
        <option>Lista indisponível</option>
      </Select>
      <Button type="button" variant="ghost" onClick={retry}>Tentar de novo</Button>
    </div>
  );
}

export function UserAsTowDriverDialog({ user, context, mayRequestVehicles, onCatalogDenied, onClose, onLinked }: {
  readonly user: User;
  readonly context: UsersApiContext;
  readonly mayRequestVehicles: boolean;
  readonly onCatalogDenied: () => void;
  readonly onClose: () => void;
  readonly onLinked: () => void;
}) {
  const suppliers = useTowDriverRead(context, true, readSuppliers);
  const yards = useTowDriverRead(context, true, readYards);
  const vehicles = useTowDriverRead(context, mayRequestVehicles, readEquipment);
  const catalogDenied = suppliers.status === "denied" || yards.status === "denied";
  const catalogsReady = suppliers.status === "ready" && yards.status === "ready";

  const [fullName, setFullName] = useState(user.name);
  const [supplierId, setSupplierId] = useState("");
  const [yardId, setYardId] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (catalogDenied) onCatalogDenied();
  }, [catalogDenied, onCatalogDenied]);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    root.current?.querySelector<HTMLInputElement>("input")?.focus();
    return () => { previous?.focus(); };
  }, []);

  const supplierVehicles = supplierId && vehicles.status === "ready"
    ? vehicles.data.items.filter((vehicle) => vehicle.supplierId === supplierId && vehicle.isActive)
    : [];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!catalogsReady || saving) return;
    setError(null);
    if (!fullName.trim() || !supplierId || !yardId) {
      setError("Preencha o nome completo, o prestador e o pátio.");
      return;
    }
    setSaving(true);
    try {
      await linkUserAsGuincheiro(context, { userId: user.id, fullName: fullName.trim(), supplierId, yardId, usualVehicleId: (vehicles.status === "ready" && vehicleId) || undefined });
      if (mounted.current) onLinked();
    } catch (failure) {
      if (mounted.current) setError(refusalText(failure));
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  if (catalogDenied) return null;

  return (
    <div ref={root} onKeyDown={(event) => { if (event.key === "Escape" && !saving) onClose(); }}>
      <Modal size="lg" open title="Usar como guincheiro" onClose={() => { if (!saving) onClose(); }}>
        <form onSubmit={submit} noValidate className="page-stack">
          <p>{user.email ? `${user.name} — ${user.email}` : user.name}</p>
          {error ? (
            <div role="alert">
              <Alert title="Não foi possível cadastrar" tone="danger">{error}</Alert>
            </div>
          ) : null}
          <div style={fields}>
            <Input id="tow-user-name" label="Nome completo *" value={fullName} autoComplete="off" onChange={(event) => setFullName(event.target.value)} />
            {suppliers.status === "unavailable" ? (
              <UnavailableCatalog id="tow-user-supplier" label="Prestador *" retry={suppliers.retry} />
            ) : (
              <Select
                id="tow-user-supplier"
                label="Prestador *"
                value={supplierId}
                disabled={suppliers.status !== "ready"}
                onChange={(event) => {
                  setSupplierId(event.target.value);
                  setVehicleId("");
                }}
              >
                <option value="">{suppliers.status === "loading" ? "Carregando…" : "Escolha o prestador"}</option>
                {suppliers.status === "ready" && suppliers.data.items.map((supplier) => (
                  <option key={supplier.id} value={supplier.id}>{supplier.name}</option>
                ))}
              </Select>
            )}
            {yards.status === "unavailable" ? (
              <UnavailableCatalog id="tow-user-yard" label="Pátio *" retry={yards.retry} />
            ) : (
              <Select id="tow-user-yard" label="Pátio *" value={yardId} disabled={yards.status !== "ready"} onChange={(event) => setYardId(event.target.value)}>
                <option value="">{yards.status === "loading" ? "Carregando…" : "Escolha o pátio"}</option>
                {yards.status === "ready" && yards.data.items.map((yard) => (
                  <option key={yard.id} value={yard.id}>{yard.name}</option>
                ))}
              </Select>
            )}
            {vehicles.status === "unavailable" ? (
              <UnavailableCatalog id="tow-user-vehicle" label="Equipamento usual (opcional)" retry={vehicles.retry} />
            ) : null}
            {vehicles.status === "ready" ? (
              <Select id="tow-user-vehicle" label="Equipamento usual (opcional)" value={vehicleId} disabled={!supplierId} onChange={(event) => setVehicleId(event.target.value)}>
                <option value="">
                  {!supplierId ? "Escolha antes o prestador" : supplierVehicles.length === 0 ? "Nenhum deste prestador" : "Sem equipamento usual"}
                </option>
                {supplierVehicles.map((vehicle) => (
                  <option key={vehicle.id} value={vehicle.id}>{`${vehicle.plate} · ${getProviderVehicleKindLabel(vehicle.kind)}`}</option>
                ))}
              </Select>
            ) : null}
          </div>
          <div className="pat-ab-detail-actions">
            <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
            <Button type="submit" disabled={saving || !catalogsReady}>{saving ? "Salvando…" : "Registrar guincheiro"}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
