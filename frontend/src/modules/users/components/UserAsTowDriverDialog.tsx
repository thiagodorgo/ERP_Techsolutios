import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";

import { DENSE_LIST_FETCH_LIMIT } from "../../../components/dense-list";
import { Alert, Button, Input, Modal, Select } from "../../../components/ui";
import { canAccessExitQueue } from "../../../layouts/appSidebarNav";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { ApiError } from "../../../services/api/client";
import { linkUserAsGuincheiro } from "../../fleet/guincheiros/guincheiros.service";
import { getProviderVehicleKindLabel, type ReboquesFilters } from "../../fleet/reboques/reboques.types";
import { useReboques } from "../../fleet/reboques/useReboques";
import type { YardsFilters } from "../../patios/yards/yards.types";
import { useYards } from "../../patios/yards/useYards";
import type { SuppliersFilters } from "../../registry/suppliers/suppliers.types";
import { useSuppliers } from "../../registry/suppliers/useSuppliers";
import type { User, UsersApiContext } from "../users.types";

// B-LEG-M09-06d — "Usar como guincheiro". Pop-up em PAISAGEM: campos em colunas, botões à vista sem rolar. Nome,
// prestador e pátio são obrigatórios; o equipamento usual é opcional e só do prestador escolhido. Nada é inferido.
const fields: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "var(--space-16)", alignItems: "start" };

const SUPPLIER_FILTERS: SuppliersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const YARD_FILTERS: YardsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const VEHICLE_FILTERS: ReboquesFilters = { search: "", isActive: true, limit: DENSE_LIST_FETCH_LIMIT };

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

export function UserAsTowDriverDialog({ user, context, onClose, onLinked }: {
  readonly user: User;
  readonly context: UsersApiContext;
  readonly onClose: () => void;
  readonly onLinked: () => void;
}) {
  const { permissions } = usePermissions();
  const { session } = useAuth();
  const canReadVehicles = canAccessExitQueue(permissions, session?.user.backendRoles, ["provider_vehicles:read"], [
    "screen:registry.providerVehicles", "screen:patios.yardDetail", "screen:patios.processDetail",
  ]);
  const suppliers = useSuppliers(SUPPLIER_FILTERS);
  const yards = useYards(YARD_FILTERS);
  const vehicles = useReboques(VEHICLE_FILTERS, { enabled: canReadVehicles });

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
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    root.current?.querySelector<HTMLInputElement>("input")?.focus();
    return () => { previous?.focus(); };
  }, []);

  const supplierVehicles = supplierId ? vehicles.items.filter((vehicle) => vehicle.supplierId === supplierId && vehicle.isActive) : [];
  const listsFailed = Boolean(suppliers.error || yards.error);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!fullName.trim() || !supplierId || !yardId) {
      setError("Preencha o nome completo, o prestador e o pátio.");
      return;
    }
    setSaving(true);
    try {
      await linkUserAsGuincheiro(context, { userId: user.id, fullName: fullName.trim(), supplierId, yardId, usualVehicleId: (canReadVehicles && vehicleId) || undefined });
      if (mounted.current) onLinked();
    } catch (failure) {
      if (mounted.current) setError(refusalText(failure));
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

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
          {listsFailed ? (
            <div role="alert">
              <Alert title="Não foi possível carregar as opções" tone="danger">
                {suppliers.error ? `${suppliers.error} ` : ""}
                {yards.error ? `${yards.error} ` : ""}
                Confira seu acesso com o administrador ou tente novamente.
              </Alert>
            </div>
          ) : null}
          <div style={fields}>
            <Input id="tow-user-name" label="Nome completo *" value={fullName} autoComplete="off" onChange={(event) => setFullName(event.target.value)} />
            <Select
              id="tow-user-supplier"
              label="Prestador *"
              value={supplierId}
              onChange={(event) => {
                setSupplierId(event.target.value);
                setVehicleId("");
              }}
            >
              <option value="">{suppliers.loading ? "Carregando…" : "Escolha o prestador"}</option>
              {suppliers.items.map((supplier) => (
                <option key={supplier.id} value={supplier.id}>{supplier.name}</option>
              ))}
            </Select>
            <Select id="tow-user-yard" label="Pátio *" value={yardId} onChange={(event) => setYardId(event.target.value)}>
              <option value="">{yards.loading ? "Carregando…" : "Escolha o pátio"}</option>
              {yards.items.map((yard) => (
                <option key={yard.id} value={yard.id}>{yard.name}</option>
              ))}
            </Select>
            {canReadVehicles ? (
              <Select id="tow-user-vehicle" label="Equipamento usual (opcional)" value={vehicleId} disabled={!supplierId} onChange={(event) => setVehicleId(event.target.value)}>
                <option value="">
                  {!supplierId ? "Escolha antes o prestador" : vehicles.error ? "Lista indisponível" : supplierVehicles.length === 0 ? "Nenhum deste prestador" : "Sem equipamento usual"}
                </option>
                {supplierVehicles.map((vehicle) => (
                  <option key={vehicle.id} value={vehicle.id}>{`${vehicle.plate} · ${getProviderVehicleKindLabel(vehicle.kind)}`}</option>
                ))}
              </Select>
            ) : null}
          </div>
          <div className="pat-ab-detail-actions">
            <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
            <Button type="submit" disabled={saving}>{saving ? "Salvando…" : "Registrar guincheiro"}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
