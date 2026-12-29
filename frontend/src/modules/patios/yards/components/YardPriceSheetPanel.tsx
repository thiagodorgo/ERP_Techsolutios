import { Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Alert, Button, Card, EmptyState, Input, Modal, Select, Skeleton } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { parseDecimalBr, validateSheetItemValue } from "../yards.adapter";
import { listYardPriceSheetItems, listYardPriceSheets, createYardPriceSheet, createYardPriceSheetItem, updateYardPriceSheetItem } from "../yards.service";
import type { YardPriceSheet, YardPriceSheetItem, YardsApiContext } from "../yards.types";

const rowStyle = { display: "flex", alignItems: "center", gap: 8, padding: "6px 0", borderBottom: "1px solid var(--tela-fio)", flexWrap: "wrap" as const };

type ItemMode = "VALUE" | "PERCENT";

// Texto digitado e ainda não salvo, por organização, pessoa e pátio: só em memória, e só volta para quem digitou, no
// pátio de origem. O modo do item anda junto, para um percentual não voltar como valor fixo; sozinho, não é rascunho.
const drafts = new Map<string, string>();
const draftModes = new Map<string, ItemMode>();
const hasDraft = (prefix: string) => [...drafts.keys()].some((key) => key.startsWith(prefix));
const dropDrafts = (prefix: string) => [drafts, draftModes].forEach((map) => [...map.keys()].filter((key) => key.startsWith(prefix)).forEach((key) => map.delete(key)));

function useDraft(key: string) {
  const [value, setValue] = useState(() => drafts.get(key) ?? "");
  const update = useCallback(
    (next: string) => {
      if (next) drafts.set(key, next);
      else drafts.delete(key);
      setValue(next);
    },
    [key],
  );
  // A gravação terminou: só limpa se o campo ainda tem o que foi enviado; o que se digitou enquanto ela corria fica.
  const clearSent = (sent: string) => {
    if (drafts.get(key) === sent) update("");
  };
  return [value, update, clearSent] as const;
}

// Sair por link com texto digitado pergunta antes (mesma interceptação do editor de checklist: sem roteador de dados não há
// bloqueio do "voltar" nem da navegação por código; nesses casos o rascunho acima guarda o texto).
function LeaveGuard({ prefix }: { readonly prefix: string }) {
  const navigate = useNavigate();
  const [leavingTo, setLeavingTo] = useState<string | null>(null);

  useEffect(() => {
    function onClickCapture(event: MouseEvent) {
      if (!hasDraft(prefix) || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      const href = anchor?.getAttribute("href");
      if (!href || anchor?.getAttribute("target") === "_blank" || !href.startsWith("/") || href.startsWith("//")) return;
      event.preventDefault();
      event.stopPropagation();
      setLeavingTo(href);
    }
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (!hasDraft(prefix)) return;
      event.preventDefault();
      event.returnValue = "";
    }
    document.addEventListener("click", onClickCapture, true);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("click", onClickCapture, true);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [prefix]);

  return (
    <Modal title="Sair sem salvar?" open={leavingTo !== null} onClose={() => setLeavingTo(null)}>
      <p>O que você digitou na planilha de custos deste pátio ainda não foi salvo.</p>
      <div className="cfg__acoes">
        <button type="button" className="pat-btn" autoFocus onClick={() => setLeavingTo(null)}>Continuar aqui</button>
        <button
          type="button"
          className="pat-btn"
          onClick={() => {
            const to = leavingTo!;
            dropDrafts(prefix);
            setLeavingTo(null);
            navigate(to);
          }}
        >
          Descartar
        </button>
      </div>
    </Modal>
  );
}

// B-LEG-M01-10 (achado 4) — a planilha é do módulo de planilhas/tarifas: a tela molda pelas permissões
// price_tables:read|create|update (as mesmas que o backend exige), nunca pelas do pátio. Criar planilha e criar
// item pedem `create`; trocar o modo de um item pede `update`.
type YardPriceSheetPanelProps = {
  readonly yardId: string;
  readonly context: YardsApiContext;
  readonly canRead: boolean;
  readonly canCreate: boolean;
  readonly canUpdate: boolean;
};

// Trocar de pessoa ou de organização recomeça a planilha: nada do anterior fica à vista nem é gravado.
export function YardPriceSheetPanel(props: YardPriceSheetPanelProps) {
  const { session } = useAuth();
  const prefix = `${props.context.tenantId ?? ""}|${session?.user.id ?? ""}|${props.yardId}|`;
  return <PriceSheetContent key={prefix} prefix={prefix} {...props} />;
}

function PriceSheetContent({
  prefix,
  yardId,
  context,
  canRead,
  canCreate,
  canUpdate,
}: YardPriceSheetPanelProps & { readonly prefix: string }) {
  const [sheets, setSheets] = useState<YardPriceSheet[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [recovered] = useState(() => hasDraft(prefix));
  const [category, setCategory, clearSentCategory] = useDraft(`${prefix}tipo`);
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
        clearSentCategory(category);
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

      <LeaveGuard prefix={prefix} />
      {recovered && hasDraft(prefix) ? <p role="status" style={{ fontSize: 13, marginTop: 0 }}>O texto que você digitou ainda não foi salvo e foi recuperado.</p> : null}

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
            <SheetRow key={sheet.id} draftPrefix={prefix} sheet={sheet} context={context} canCreate={canCreate} canUpdate={canUpdate} />
          ))}
        </div>
      )}
    </Card>
  );
}

function SheetRow({ draftPrefix, sheet, context, canCreate, canUpdate }: { readonly draftPrefix: string; readonly sheet: YardPriceSheet; readonly context: YardsApiContext; readonly canCreate: boolean; readonly canUpdate: boolean }) {
  const [items, setItems] = useState<YardPriceSheetItem[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const rowPrefix = `${draftPrefix}${sheet.id}|`;
  const [name, setName, clearSentName] = useDraft(`${rowPrefix}item`);
  const [mode, setMode] = useState<ItemMode>(() => (hasDraft(rowPrefix) ? draftModes.get(rowPrefix) : undefined) ?? "VALUE");
  const [value, setValue, clearSentValue] = useDraft(`${rowPrefix}valor`);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    draftModes.set(rowPrefix, mode);
  }, [rowPrefix, mode]);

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
        clearSentName(name);
        clearSentValue(value);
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
          <Select label="Modo" value={mode} onChange={(event) => setMode(event.target.value as ItemMode)}>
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
