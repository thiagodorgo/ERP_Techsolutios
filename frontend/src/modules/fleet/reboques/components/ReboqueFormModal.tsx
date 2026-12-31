import { useCallback, useEffect, useState, type FormEvent } from "react";

import { DENSE_LIST_FETCH_LIMIT } from "../../../../components/dense-list";
import { StatePanel } from "../../../../components/patterns";
import { Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useSuppliers } from "../../../registry/suppliers/useSuppliers";
import type { SuppliersFilters } from "../../../registry/suppliers/suppliers.types";
import { useYards } from "../../../patios/yards/useYards";
import type { YardsFilters } from "../../../patios/yards/yards.types";
import { describeReboqueError } from "../reboques.adapter";
import { createReboque, listTransportadores, updateReboque } from "../reboques.service";
import { reboqueChanges } from "../reboques.changes";
import { getProviderVehicleKindLabel, PROVIDER_VEHICLE_KINDS } from "../reboques.types";
import type { ReboqueCreatePayload, ReboqueItem, ReboqueUpdatePayload, ReboquesApiContext, TransportadorOption } from "../reboques.types";
import { TransportadorFormModal } from "./TransportadorFormModal";

// Pop-up em PAISAGEM (D-POPUP-PAISAGEM): centralizado, com os campos em colunas e o rodapé de
// ações sempre à vista, sem rolar a página. Mesmo padrão de AuthorityCredentialFormModal.

// O fornecedor é escolhido por SELECT populado pela listagem de fornecedores (read). Mesma janela
// da tela — a busca/paginação client-side não cabe dentro do pop-up; o backend recebe só o `limit`.
const STABLE_SUPPLIER_FILTERS: SuppliersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_YARD_FILTERS: YardsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

type Props = {
  readonly reboque: ReboqueItem | null;
  readonly context: ReboquesApiContext;
  readonly onClose: () => void;
  readonly onSaved: (saved?: ReboqueItem) => void;
};

export function ReboqueFormModal({ reboque, context, onClose, onSaved }: Props) {
  const isEdit = Boolean(reboque);
  const suppliers = useSuppliers(STABLE_SUPPLIER_FILTERS, { allPages: true });
  const yards = useYards(STABLE_YARD_FILTERS);

  // A página resolve o DTO único antes de editar; por isso a vigência atual chega preenchida.
  const [plate, setPlate] = useState(reboque?.plate ?? "");
  const [brand, setBrand] = useState(reboque?.brand ?? "");
  const [model, setModel] = useState(reboque?.model ?? "");
  const [trailerPlate, setTrailerPlate] = useState(reboque?.trailerPlate ?? "");
  const [kind, setKind] = useState(reboque?.kind ?? "");
  const [isActive, setIsActive] = useState<boolean>(reboque?.isActive ?? true);
  // O dia da validade são os 10 primeiros caracteres da data do servidor (nunca reinterpretada no fuso do navegador).
  const initialAuthorizedUntil = reboque?.authorizedUntil?.slice(0, 10) ?? "";
  const [authorizedUntil, setAuthorizedUntil] = useState(initialAuthorizedUntil);
  const [supplierId, setSupplierId] = useState(reboque?.supplierId ?? "");
  const [yardId, setYardId] = useState(reboque?.yardId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // B-FECHA-BOLETO-TRANSPORTE (F5b) — transportador: só com a chave de tela dele; sem ela, nenhum pedido sai e o
  // formulário salva sem o campo (o vínculo que existir fica como está). O servidor é quem valida o vínculo.
  const { can } = usePermissions();
  const canPickTransporter = can("parties:screen_authorized_transporters");
  const [transporterPartyId, setTransporterPartyId] = useState(reboque?.transporterPartyId ?? "");
  const [transporters, setTransporters] = useState<{ readonly status: "loading" | "ready" | "error"; readonly items: TransportadorOption[] }>({ status: "loading", items: [] });
  const [newTransporterOpen, setNewTransporterOpen] = useState(false);
  const loadTransporters = useCallback(async () => {
    setTransporters((current) => ({ status: "loading", items: current.items }));
    try {
      const items = await listTransportadores(context);
      setTransporters({ status: "ready", items });
    } catch {
      setTransporters((current) => ({ status: "error", items: current.items }));
    }
  }, [context]);
  useEffect(() => {
    if (canPickTransporter) void loadTransporters();
  }, [canPickTransporter, loadTransporters]);
  // O vínculo gravado que não vem na lista (papel encerrado) continua visível, sem parecer "sem transportador".
  const unknownCurrent = transporterPartyId !== "" && transporters.status === "ready" && !transporters.items.some((item) => item.id === transporterPartyId);

  // Cadastro NOVO nasce completo: fornecedor, pátio e validade são obrigatórios (linha 14 da tabela do dono).
  function buildCreatePayload(): ReboqueCreatePayload {
    return {
      plate: plate.trim(),
      kind,
      isActive,
      authorizedUntil: authorizedUntil,
      supplierId: supplierId,
      yardId: yardId,
      ...(canPickTransporter ? { transporterPartyId } : {}),
      brand: brand.trim(),
      model: model.trim(),
      trailerPlate: trailerPlate.trim(),
    };
  }

  // Edição manda SÓ o que a pessoa mudou: reenviar a validade, o fornecedor, o pátio ou `isActive` de uma tela
  // aberta há tempo desfaria o que outra pessoa gravou (a data nula tira a autorização; `isActive` reativaria).
  // O legado pode ter pátio nulo: vazio no formulário NÃO é "trocar para vazio", é "deixar como está".
  function buildChanges(): ReboqueUpdatePayload {
    return reboqueChanges(buildCreatePayload(), reboque!, initialAuthorizedUntil);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!plate.trim() || !kind) {
      setError("Preencha a placa e o tipo do reboque.");
      return;
    }
    // Na edição, o que já estava informado não pode ser retirado (o antigo que nunca teve segue editável).
    if (isEdit && ((reboque?.supplierId && !supplierId) || (reboque?.yardId && !yardId))) {
      setError("O fornecedor e o pátio já informados não podem ser retirados. Escolha outro.");
      return;
    }
    // A regra de completude vale para o cadastro NOVO; a edição de um reboque legado pode ser parcial.
    if (!isEdit && (!supplierId || !yardId || !authorizedUntil)) {
      setError("Reboque novo precisa de fornecedor, pátio e validade (Autorizado até).");
      return;
    }

    setSaving(true);
    try {
      if (isEdit && reboque) {
        const changes = buildChanges();
        if (Object.keys(changes).length === 0) {
          onClose();
          return;
        }
        const updated = await updateReboque(context, reboque.id, changes);
        onSaved(updated ?? undefined);
      } else {
        const created = await createReboque(context, buildCreatePayload());
        onSaved(created ?? undefined);
      }
    } catch (cause) {
      setError(describeReboqueError(cause, "Não foi possível salvar o reboque."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
    <Modal size="lg" open title={isEdit ? "Editar reboque" : "Novo reboque"} onClose={onClose}>
      <form onSubmit={submit} noValidate className="page-stack fleet-registration-form">
        {error ? (
          <StatePanel embedded tone="error" title="Não foi possível salvar" detail={error} />
        ) : null}
        {suppliers.error ? (
          <StatePanel embedded tone="error" title="A lista de fornecedores não carregou" detail="Feche e abra de novo para tentar." />
        ) : null}
        {yards.error ? (
          <StatePanel embedded tone="error" title="A lista de pátios não carregou" detail="Feche e abra de novo para tentar." />
        ) : null}
        <div className="pat-reboques-fields">
          <Input id="reboque-plate" label="Placa *" value={plate} maxLength={12} autoComplete="off" onChange={(event) => setPlate(event.target.value)} />
          <Select id="reboque-kind" label="Tipo *" value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="">Escolha o tipo</option>
            {PROVIDER_VEHICLE_KINDS.map((option) => (
              <option key={option} value={option}>
                {getProviderVehicleKindLabel(option)}
              </option>
            ))}
          </Select>
          <Input id="reboque-trailer-plate" label="Placa do reboque" helper="A segunda placa, quando houver." value={trailerPlate} maxLength={12} autoComplete="off" onChange={(event) => setTrailerPlate(event.target.value)} />
          <Input id="reboque-brand" label="Marca" value={brand} maxLength={80} autoComplete="off" onChange={(event) => setBrand(event.target.value)} />
          <Input id="reboque-model" label="Modelo" value={model} maxLength={80} autoComplete="off" onChange={(event) => setModel(event.target.value)} />
          <Input id="reboque-authorized-until" label="Autorizado até *" helper="Sem data, o reboque não pode retirar veículo." type="date" value={authorizedUntil} onChange={(event) => setAuthorizedUntil(event.target.value)} />
          <Select id="reboque-supplier" label="Fornecedor *" value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>
            <option value="">Escolha o fornecedor</option>
            {suppliers.items.map((supplier) => (
              <option key={supplier.id} value={supplier.id}>
                {supplier.name}
              </option>
            ))}
          </Select>
          <Select id="reboque-yard" label="Pátio *" value={yardId} onChange={(event) => setYardId(event.target.value)}>
            <option value="">Escolha o pátio</option>
            {yards.items.map((yard) => (
              <option key={yard.id} value={yard.id}>
                {yard.name}
              </option>
            ))}
          </Select>
          {canPickTransporter ? (
            <div style={{ display: "grid", gap: "var(--space-8)", alignContent: "start" }}>
              <Select id="reboque-transporter" label="Transportador (proprietário do reboque)" value={transporterPartyId} disabled={transporters.status === "loading"} onChange={(event) => setTransporterPartyId(event.target.value)}>
                <option value="">{transporters.status === "loading" ? "Carregando transportadores…" : "Sem transportador"}</option>
                {unknownCurrent ? <option value={transporterPartyId}>Transportador atual (fora da lista)</option> : null}
                {transporters.items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.document ? `${item.name} · ${item.document}` : item.name}
                  </option>
                ))}
              </Select>
              {transporters.status === "error" ? (
                <div role="alert">
                  Não foi possível carregar os transportadores. <Button type="button" variant="ghost" size="sm" onClick={() => void loadTransporters()}>Tentar novamente</Button>
                </div>
              ) : null}
              {transporters.status === "ready" && transporters.items.length === 0 ? <small>Nenhum transportador autorizado cadastrado.</small> : null}
              <div>
                <Button type="button" variant="secondary" size="sm" onClick={() => setNewTransporterOpen(true)}>Novo transportador</Button>
              </div>
            </div>
          ) : null}
          <Checkbox label="Reboque ativo" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
        </div>
        <footer className="pat-ab-detail-actions fleet-form-actions">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Registrar reboque"}
          </Button>
        </footer>
      </form>
    </Modal>
    {newTransporterOpen && canPickTransporter ? (
      <TransportadorFormModal
        context={context}
        onClose={() => setNewTransporterOpen(false)}
        onCreated={(created) => {
          setNewTransporterOpen(false);
          setTransporters((current) => ({ status: "ready", items: [...current.items.filter((item) => item.id !== created.id), created] }));
          setTransporterPartyId(created.id);
        }}
      />
    ) : null}
    </>
  );
}