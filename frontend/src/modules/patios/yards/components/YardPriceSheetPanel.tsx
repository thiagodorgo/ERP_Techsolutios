import { Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Alert, Button, Card, EmptyState, Input, Select, Skeleton } from "../../../../components/ui";
import { parseDecimalBr, validateSheetItemValue } from "../yards.adapter";
import { listYardPriceSheetItems, listYardPriceSheets, createYardPriceSheet, createYardPriceSheetItem, updateYardPriceSheetItem } from "../yards.service";
import type { YardPriceSheet, YardPriceSheetItem, YardsApiContext } from "../yards.types";

const rowStyle = { display: "flex", alignItems: "center", gap: 8, padding: "6px 0", borderBottom: "1px solid var(--tela-fio)", flexWrap: "wrap" as const };

// B-LEG-M01-10 (achado 4) — a planilha é do módulo de planilhas/tarifas: a tela molda pelas permissões
// price_tables:read|create|update (as mesmas que o backend exige), nunca pelas do pátio. Criar planilha e criar
// item pedem `create`; trocar o modo de um item pede `update`.
export function YardPriceSheetPanel({
  yardId,
  context,
  canRead,
  canCreate,
  canUpdate,
}: {
  readonly yardId: string;
  readonly context: YardsApiContext;
  readonly canRead: boolean;
  readonly canCreate: boolean;
  readonly canUpdate: boolean;
}) {
  const [sheets, setSheets] = useState<YardPriceSheet[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    if (!yardId || !canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setSheets(await listYardPriceSheets(context, yardId));
    } catch {
      setError("Não foi possível carregar a planilha de custos.");
      setSheets([]);
    } finally {
      setLoading(false);
    }
  }, [canRead, context, yardId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function addSheet() {
    const value = category.trim();
    if (!value) return;
    setCreating(true);
    setError(null);
    try {
      const created = await createYardPriceSheet(context, { yardId, vehicleCategory: value });
      if (created) {
        setSheets((current) => [created, ...current]);
        setCategory("");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível criar a planilha.");
    } finally {
      setCreating(false);
    }
  }

  if (!canRead) {
    return (
      <Card title="Planilha de custos do pátio">
        <p style={{ color: "var(--tela-texto-3)", fontSize: 13, margin: 0 }}>Seu perfil não tem acesso à planilha de custos.</p>
      </Card>
    );
  }
  if (loading) return <Skeleton lines={3} />;
  if (error && sheets.length === 0) {
    return (
      <Alert title="Planilha de custos" tone="warning">
        {error}{" "}
        <Button type="button" size="sm" variant="secondary" onClick={() => void load()}>
          Tentar de novo
        </Button>
      </Alert>
    );
  }

  return (
    <Card title="Planilha de custos do pátio">
      <p style={{ color: "var(--tela-texto-3)", fontSize: 13, marginTop: 0 }}>
        Precificação por tipo de veículo com itens de Valor ou Percentual. O motor de preços que consome estes itens é o módulo de planilhas/tarifas.
      </p>

      {canCreate ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
          <Input label="Tipo de veículo" value={category} onChange={(event) => setCategory(event.target.value)} maxLength={40} placeholder="Ex.: CARRO, MOTO, PESADO" />
          <Button type="button" size="sm" onClick={addSheet} disabled={creating || !category.trim()} style={{ marginTop: 4 }}>
            <Plus size={14} aria-hidden /> Planilha
          </Button>
        </div>
      ) : null}

      {sheets.length === 0 ? (
        <EmptyState title="Nenhuma planilha cadastrada" detail="Adicione a primeira planilha por tipo de veículo para precificar os itens de custódia deste pátio." />
      ) : (
        <div>
          {sheets.map((sheet) => (
            <SheetRow key={sheet.id} sheet={sheet} context={context} canCreate={canCreate} canUpdate={canUpdate} />
          ))}
        </div>
      )}
    </Card>
  );
}

function SheetRow({ sheet, context, canCreate, canUpdate }: { readonly sheet: YardPriceSheet; readonly context: YardsApiContext; readonly canCreate: boolean; readonly canUpdate: boolean }) {
  const [items, setItems] = useState<YardPriceSheetItem[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"VALUE" | "PERCENT">("VALUE");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    void loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet.id]);

  async function loadItems() {
    setLoadingItems(true);
    try {
      setItems(await listYardPriceSheetItems(context, sheet.id));
    } catch {
      setItems([]);
    } finally {
      setLoadingItems(false);
    }
  }

  async function addItem() {
    if (!name.trim() || !value.trim()) return;
    // B-LEG-M01-10 (achado 1) — o campo aceita o formato brasileiro ("120,50"); converte ANTES de enviar e
    // valida com as mesmas regras do servidor. `Number("120,50")` era NaN e virava 400 "value is required".
    const invalid = validateSheetItemValue(value, mode);
    const parsed = parseDecimalBr(value);
    if (invalid || parsed === null) {
      setLocalError(invalid ?? "Valor inválido.");
      return;
    }
    setBusy(true);
    setLocalError(null);
    try {
      const created = await createYardPriceSheetItem(context, sheet.id, { name: name.trim(), pricingMode: mode, value: parsed });
      if (created) {
        setItems((current) => [...current, created]);
        setName("");
        setValue("");
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Não foi possível adicionar o item.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleMode(item: YardPriceSheetItem) {
    if (!canUpdate) return;
    const next = item.pricingMode === "VALUE" ? "PERCENT" : "VALUE";
    if (next === "PERCENT" && Number(item.value) > 100) {
      setLocalError(`"${item.name}" vale mais de 100 — ajuste o valor antes de passar para percentual.`);
      return;
    }
    setLocalError(null);
    try {
      const updated = await updateYardPriceSheetItem(context, item.id, { pricingMode: next });
      if (updated) setItems((current) => current.map((candidate) => (candidate.id === item.id ? updated : candidate)));
    } catch (err) {
      // Mantém o valor anterior (o backend é a autoridade) e diz o motivo.
      setLocalError(err instanceof Error ? err.message : "Não foi possível trocar o modo do item.");
    }
  }

  return (
    <div style={{ marginBottom: 12, border: "1px solid var(--tela-fio)", borderRadius: 10, padding: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong style={{ textTransform: "uppercase", letterSpacing: "0.02em" }}>{sheet.vehicleCategory}</strong>
        <span style={{ color: "var(--tela-texto-3)", fontSize: 12 }}>{items.length} item(ns)</span>
      </div>

      {loadingItems ? (
        <Skeleton lines={2} />
      ) : items.length === 0 ? (
        <p style={{ color: "var(--tela-texto-3)", fontSize: 13 }}>Nenhum item nesta planilha.</p>
      ) : (
        <div style={{ margin: "8px 0" }}>
          {items.map((item) => (
            <div key={item.id} style={rowStyle}>
              <span style={{ flex: 1 }}>{item.name}</span>
              <span style={{ color: "var(--tela-texto-3)", fontSize: 12 }}>{item.pricingModeLabel}</span>
              <strong>{Number(item.value).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}</strong>
              {canUpdate ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => toggleMode(item)} aria-label={`Alternar modo do item ${item.name}`}>
                  {item.pricingMode === "VALUE" ? "Valor" : "Percentual"}
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {canCreate ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Input label="Item" value={name} onChange={(event) => setName(event.target.value)} maxLength={160} placeholder="Ex.: Diária" />
          <Select label="Modo" value={mode} onChange={(event) => setMode(event.target.value as "VALUE" | "PERCENT")}>
            <option value="VALUE">Valor</option>
            <option value="PERCENT">Percentual</option>
          </Select>
          <Input label="Valor" value={value} onChange={(event) => setValue(event.target.value)} inputMode="decimal" placeholder="0,00" />
          <Button type="button" size="sm" onClick={addItem} disabled={busy || !name.trim() || !value.trim()} style={{ marginTop: 4 }}>
            <Plus size={14} aria-hidden /> Item
          </Button>
        </div>
      ) : null}

      {localError ? <small className="form-error">{localError}</small> : null}
    </div>
  );
}

export default YardPriceSheetPanel;
