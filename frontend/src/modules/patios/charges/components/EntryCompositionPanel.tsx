import { Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import { Alert, Button, Card, Skeleton } from "../../../../components/ui";
import { formatMoney, parseEntryDecimalInput } from "../charges.adapter";
import type { EntryChargeOption, EntryCompositionItemInput } from "../charges.types";
import type { useEntryComposition } from "../useEntryComposition";

type DraftRow = {
  readonly serviceCatalogId: string;
  readonly kind: "REMOVAL" | "ADDITIONAL";
  readonly value: string;
};

function emptyRow(options: readonly EntryChargeOption[]): DraftRow {
  return { serviceCatalogId: options[0]?.serviceCatalogId ?? "", kind: "ADDITIONAL", value: "" };
}

function removalRow(options: readonly EntryChargeOption[]): DraftRow {
  return { ...emptyRow(options), kind: "REMOVAL", value: options[0]?.billingMode === "UNIT" ? "1" : "" };
}

export function EntryCompositionPanel({
  entry,
  required,
  removalOnly = false,
}: {
  readonly entry: ReturnType<typeof useEntryComposition>;
  readonly required: boolean;
  /** Veículo já recebido sem a remoção: uma linha só, de remoção, sempre pelo preço da tarifa e sem isenção. */
  readonly removalOnly?: boolean;
}) {
  const [mode, setMode] = useState<"items" | "exemption">("items");
  const [rows, setRows] = useState<readonly DraftRow[]>([]);
  const [exemptionReason, setExemptionReason] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const rowRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    if (rows.length === 0 && entry.options.length > 0) setRows([removalOnly ? removalRow(entry.options) : emptyRow(entry.options)]);
  }, [entry.options, removalOnly, rows.length]);

  useEffect(() => {
    const index = entry.error?.itemIndex;
    if (index !== undefined && index < rows.length) rowRefs.current[index]?.focus();
  }, [entry.error?.itemIndex, rows.length]);

  if (!entry.canRead) return null;
  if (removalOnly && entry.receipt?.exempt) {
    return (
      <Card title="Remoção do veículo">
        <Alert title="Entrada registrada com isenção" tone="info">
          A isenção continua valendo e a remoção não é cobrada.{entry.receipt.exemptionReason ? ` Motivo: ${entry.receipt.exemptionReason}` : ""}
        </Alert>
      </Card>
    );
  }
  // Sem o recibo lido, ou recém-lançada, ou sem a permissão: na ficha de quem já entrou não há o que oferecer.
  if (removalOnly && (entry.receipt === null || entry.result !== null || !entry.canCreate) && !entry.error) return null;
  if (entry.loading && entry.receipt === null) return <Skeleton lines={4} />;
  if (entry.error && entry.receipt === null) {
    return <StatePanel tone="error" title="Não foi possível carregar a composição" detail={entry.error.message} actions={<StatePanelAction label="Tentar novamente" onClick={() => void entry.retry()} />} embedded />;
  }
  if (entry.receipt?.registered && !removalOnly) {
    return (
      <Card title="Composição da entrada">
        <Alert title={entry.receipt.exempt ? "Isenção registrada" : "Composição registrada"} tone="info">
          {entry.receipt.exempt ? entry.receipt.exemptionReason ?? "A entrada foi registrada como isenta." : "Os itens da entrada já foram registrados e a guia foi atualizada."}
        </Alert>
        {entry.result?.charges.map((line) => (
          <div key={line.id} className="m03-entry-composition__result-row">
            <span>{line.serviceCatalogName ?? line.kindLabel}</span>
            <strong>{formatMoney(line.totalAmount)} {/* M03-03e-b server total */}</strong>
          </div>
        ))}
      </Card>
    );
  }
  if (!entry.canCreate) {
    return <StatePanel tone="empty" title="Composição ainda não registrada" detail="A consulta está disponível, mas o seu perfil não pode registrar itens da entrada." embedded />;
  }

  const updateRow = (index: number, patch: Partial<DraftRow>) => {
    setRows((current) => current.map((row, position) => (position === index ? { ...row, ...patch } : row)));
  };

  const handleSubmit = async () => {
    setValidationError(null);
    if (mode === "exemption") {
      const reason = exemptionReason.trim();
      if (reason.length < 5 || reason.length > 500) {
        setValidationError("Informe um motivo de isenção entre 5 e 500 caracteres.");
        return;
      }
      await entry.submit({ exemptionReason: reason });
      return;
    }
    if (rows.length === 0) {
      setValidationError("Inclua pelo menos um item.");
      return;
    }
    const items: EntryCompositionItemInput[] = [];
    for (const [index, row] of rows.entries()) {
      const option = entry.options.find((candidate) => candidate.serviceCatalogId === row.serviceCatalogId);
      if (option?.billingMode === "AMOUNT" && (removalOnly || !entry.canPrice)) {
        items.push({ serviceCatalogId: row.serviceCatalogId, kind: row.kind });
        continue;
      }
      const parsed = parseEntryDecimalInput(row.value);
      if (!option || !parsed.ok) {
        setValidationError(`Corrija a quantidade ou o valor do item ${index + 1}; use no máximo duas casas decimais.`);
        rowRefs.current[index]?.focus();
        return;
      }
      items.push(option.billingMode === "AMOUNT"
        ? { serviceCatalogId: row.serviceCatalogId, kind: row.kind, unitAmount: parsed.value }
        : { serviceCatalogId: row.serviceCatalogId, kind: row.kind, informedQuantity: parsed.value });
    }
    await entry.submit({ items });
  };

  return (
    <Card title={removalOnly ? "Remoção do veículo" : "Composição da entrada"}>
      <div className="m03-entry-composition" aria-busy={entry.saving}>
        {required ? <Alert title="Composição obrigatória" tone="warning">Este retrato do processo exige a composição antes da ativação da custódia.</Alert> : null}
        {removalOnly ? <Alert title="Remoção ainda não lançada" tone="warning">O veículo foi recebido sem a cobrança da remoção. Escolha o serviço; o preço vem da tarifa vigente na entrada.</Alert> : null}
        {entry.canPrice && !removalOnly ? <fieldset className="m03-entry-composition__mode">
          <legend>Forma de registro</legend>
          <label><input type="radio" checked={mode === "items"} onChange={() => setMode("items")} /> Informar itens</label>
          <label><input type="radio" checked={mode === "exemption"} onChange={() => setMode("exemption")} /> Registrar isenção</label>
        </fieldset> : null}

        {mode === "exemption" ? (
          <label className="ui-field">
            <span>Motivo da isenção *</span>
            <textarea className="ui-input" rows={3} maxLength={500} value={exemptionReason} onChange={(event) => setExemptionReason(event.target.value)} />
          </label>
        ) : entry.options.length === 0 ? (
          <StatePanel tone="empty" title="Nenhum serviço disponível" detail="Não há serviço ativo com tarifa vigente para a entrada deste processo." embedded />
        ) : (
          <div className="m03-entry-composition__rows">
            {rows.map((row, index) => {
              const option = entry.options.find((candidate) => candidate.serviceCatalogId === row.serviceCatalogId);
              const tariffPrice = option?.billingMode === "AMOUNT" && (removalOnly || !entry.canPrice);
              return (
                <div className="m03-entry-composition__row" key={`${index}-${row.serviceCatalogId}`}>
                  <label className="ui-field"><span>Serviço</span><select className="ui-input" value={row.serviceCatalogId} onChange={(event) => updateRow(index, { serviceCatalogId: event.target.value, value: removalOnly && entry.options.find((item) => item.serviceCatalogId === event.target.value)?.billingMode === "UNIT" ? "1" : "" })}>{entry.options.map((item) => <option key={item.serviceCatalogId} value={item.serviceCatalogId}>{item.serviceCatalogName}</option>)}</select></label>
                  {removalOnly ? null : <label className="ui-field"><span>Tipo</span><select className="ui-input" value={row.kind} onChange={(event) => updateRow(index, { kind: event.target.value as DraftRow["kind"] })}><option value="ADDITIONAL">Adicional</option><option value="REMOVAL">Remoção</option></select></label>}
                  <label className="ui-field"><span>{option?.billingMode === "AMOUNT" ? "Valor" : "Quantidade"}</span><input ref={(element) => { rowRefs.current[index] = element; }} className="ui-input" inputMode="decimal" disabled={tariffPrice} value={tariffPrice ? "Preço da tarifa" : row.value} onChange={(event) => updateRow(index, { value: event.target.value })} aria-invalid={entry.error?.itemIndex === index || undefined} /></label>
                  {removalOnly ? null : <Button type="button" size="sm" variant="ghost" aria-label={`Remover item ${index + 1}`} onClick={() => setRows((current) => current.filter((_, position) => position !== index))}><Trash2 size={14} aria-hidden /></Button>}
                </div>
              );
            })}
            {removalOnly ? null : <Button type="button" size="sm" variant="secondary" onClick={() => setRows((current) => [...current, emptyRow(entry.options)])}><Plus size={14} aria-hidden /> Adicionar item</Button>}
          </div>
        )}

        {validationError || entry.error ? <Alert title="Revise o registro" tone="danger">{validationError ?? entry.error?.message}</Alert> : null}
        <div className="m03-entry-composition__actions"><Button type="button" disabled={entry.saving || (mode === "items" && entry.options.length === 0)} onClick={() => void handleSubmit()}>{entry.saving ? "Registrando…" : removalOnly ? "Lançar remoção" : "Registrar composição"}</Button></div>
      </div>
    </Card>
  );
}
