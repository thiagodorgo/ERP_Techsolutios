import { useEffect, useState, type FormEvent } from "react";

import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { Alert, Button, Modal, Skeleton } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { listFinancialAccounts } from "../../finance/accounts/financial-accounts.service";
import { listYardGroups } from "../../patios/yards/yards.service";
import { legacyCriteriaLabel } from "../legacy-archive.labels";
import { completeLegacyHold } from "../legacy-archive.service";
import type { LegacyArchiveApiContext, LegacyImportIssue } from "../legacy-archive.types";

export function groupCompletableLegacyHolds(issues: readonly LegacyImportIssue[]) {
  const groups = new Map<string, LegacyImportIssue[]>();
  for (const issue of issues) {
    if (!issue.completion || issue.state !== "open") continue;
    const { kind, fields, yardOptions, profileOptions } = issue.completion;
    const { yardRef, yardName } = issue.completion;
    // Uma pendência sem origem identificada só pode ser tratada individualmente.
    const key = JSON.stringify([
      issue.importBatchId, yardRef || null, yardRef && yardName && issue.importBatchId ? null : issue.id,
      kind, [...fields].sort(), yardOptions?.map(({ id }) => id).sort(), profileOptions?.map(({ id }) => id).sort(),
    ]);
    const group = groups.get(key) ?? [];
    group.push(issue);
    groups.set(key, group);
  }
  return [...groups.values()];
}

type Option = { readonly id: string; readonly name: string };
type Options = { readonly groups: readonly Option[]; readonly accounts: readonly Option[] };
type EntryResult = { readonly ok: boolean; readonly message: string; readonly needsSharedConfirmation?: boolean };
const userFieldsByReason: Readonly<Record<string, string>> = {
  name_missing: "name", email_invalid: "email", email_duplicated: "email",
  email_conflicts_with_current_user: "email", operational_scope_unresolved: "yardLegacyIds",
  permission_mapping_unresolved: "legacyProfileKey",
};
const emptyOptions: Options = { groups: [], accounts: [] };

export function LegacyCriteriaWindowModal({ context, issues, batch, onClose, onSaved }: {
  readonly context: LegacyArchiveApiContext;
  readonly issues: readonly LegacyImportIssue[];
  readonly batch: boolean;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const groups = groupCompletableLegacyHolds(issues).filter((group) => !batch || group.length > 1);
  // Preserve the open form and result rows when the page refreshes after a saved record.
  const [initialGroups] = useState(groups);
  const [groupIndex, setGroupIndex] = useState(0);
  const lots = [...new Set(initialGroups.map(([issue]) => issue?.importBatchId))];
  const group = initialGroups[groupIndex] ?? [];
  const [results, setResults] = useState<ReadonlyMap<string, EntryResult>>(new Map());
  const initialFields = group[0]?.completion?.fields ?? [];
  const [extraFields, setExtraFields] = useState<readonly string[]>([]);
  const fields = [...new Set([...initialFields, ...extraFields])];
  const needsGroups = fields.includes("yard_group_id");
  const needsAccounts = fields.includes("financial_account_id");
  const [options, setOptions] = useState<Options>(emptyOptions);
  const [loading, setLoading] = useState(needsGroups || needsAccounts);
  const [optionError, setOptionError] = useState(false);
  const [optionsAttempt, setOptionsAttempt] = useState(0);
  const [picked, setPicked] = useState(new Set(group.map(({ id }) => id)));
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!needsGroups && !needsAccounts) {
      setLoading(false);
      setOptionError(false);
      return;
    }
    let active = true;
    setLoading(true);
    setOptionError(false);
    Promise.all([
      needsGroups ? listYardGroups(context) : Promise.resolve([]),
      needsAccounts ? listFinancialAccounts(context) : Promise.resolve(null),
    ]).then(([yardGroups, finance]) => {
      if (!active) return;
      if (finance && finance.source !== "api") throw new Error("account_list_unavailable");
      setOptions({ groups: yardGroups.filter(({ active }) => active), accounts: finance?.items.filter(({ active }) => active) ?? [] });
    }).catch(() => {
      if (active) setOptionError(true);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [context, needsGroups, needsAccounts, optionsAttempt]);

  const pending = group.filter(({ id }) => !results.get(id)?.ok);
  const selected = pending.filter(({ id }) => picked.has(id));
  const allPicked = pending.length > 0 && selected.length === pending.length;
  const toggle = (id: string) => setPicked((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || loading || optionError || !selected.length) return;
    setBusy(true);
    const outcome = new Map(results);
    let saved = false;
    try {
      for (const issue of selected) {
        try {
          await completeLegacyHold(context, issue.id, issue.completion!.kind, answers, confirm);
          outcome.set(issue.id, { ok: true, message: "Cadastro concluído" });
          saved = true;
        } catch (error) {
          const reason = error instanceof ApiError ? error.reason : undefined;
          const message = reason === "shared_account_confirmation_required"
            ? "Confirme o uso da mesma conta em mais de um pátio."
            : reason === "issue_already_decided" ? "Esta pendência já foi decidida."
              : "O cadastro continua na espera. Confira os dados e tente novamente.";
          const field = reason ? userFieldsByReason[reason] : undefined;
          if (issue.completion?.kind === "user" && field && !batch) {
            setExtraFields((current) => [...new Set([...current, field])]);
          }
          outcome.set(issue.id, {
            ok: false,
            needsSharedConfirmation: reason === "shared_account_confirmation_required",
            message: issue.completion?.kind === "user" && field ? "Confira o campo " + legacyCriteriaLabel(field) + "." : message,
          });
        }
      }
      setResults(outcome);
      if (saved) onSaved();
    } finally {
      setBusy(false);
    }
  };
  const columns: DenseColumn<LegacyImportIssue>[] = [
    { key: "selected", header: "Seleção", render: ({ id, completion }) => <input aria-label={"Selecionar " + completion?.label} type="checkbox"
      checked={picked.has(id)} disabled={busy || results.get(id)?.ok} onChange={() => toggle(id)} /> },
    { key: "record", header: "Registro", render: ({ completion }) => completion?.label },
    { key: "result", header: "Situação", render: ({ id }) => results.get(id)?.message ?? "Na espera" },
  ];

  return (
    <Modal title={batch ? "Completar em lote" : "Completar cadastro"} size="lg" open onClose={busy ? undefined : onClose}>
      <form className="legacy-criteria-form" onSubmit={(event) => void submit(event)}>
        {batch ? (
          <>
            {initialGroups.length > 1 ? (
              <label>
                Pátio e critérios
                <select className="ui-input" value={groupIndex} disabled={busy} onChange={(event) => {
                  const index = Number(event.target.value);
                  setGroupIndex(index);
                  setPicked(new Set(initialGroups[index]?.map(({ id }) => id)));
                  setAnswers({});
                  setConfirm(false);
                }}>
                  {initialGroups.map((rows, index) => <option key={rows[0]?.id} value={index}>
                    {rows[0]?.completion?.yardName}
                    {lots.length > 1 ? " · Lote " + (lots.indexOf(rows[0]?.importBatchId) + 1) : ""}
                    {" · " + rows[0]?.completion?.fields.map(legacyCriteriaLabel).join(", ")}
                  </option>)}
                </select>
              </label>
            ) : <span>{group[0]?.completion?.yardName}</span>}
            <label>
              <input type="checkbox" checked={allPicked} disabled={!pending.length || busy}
                onChange={() => setPicked(new Set(allPicked ? [] : pending.map(({ id }) => id)))} /> Marcar todos
            </label>
            <div className="legacy-criteria-batch-list" role="region" aria-label="Registros do lote" tabIndex={0}>
              <DenseTable columns={columns} rows={group} keyForRow={({ id }) => id} sort={null} onSort={() => {}} />
            </div>
          </>
        ) : <span>
          {group[0]?.completion?.label}
          {group[0]?.completion?.kind === "user" && group[0].completion.yardName && " · " + group[0].completion.yardName}
        </span>}
        {loading ? <Skeleton lines={2} /> : null}
        {optionError ? (
          <Alert tone="warning" title="Não foi possível carregar as opções">
            <Button type="button" variant="secondary" onClick={() => setOptionsAttempt((current) => current + 1)}>Tentar novamente</Button>
          </Alert>
        ) : null}
        {pending.length && !loading && !optionError ? (
          <div className="legacy-criteria-fields">
            {fields.map((field) => {
              const criteria = group[0]?.completion;
              const choices = field === "yard_group_id" ? options.groups
                : field === "financial_account_id" ? options.accounts
                  : field === "legacyProfileKey" ? criteria?.profileOptions : null;
              const setAnswer = (value: string) => setAnswers((current) => ({ ...current, [field]: value }));
              const yardOptions = field === "yardLegacyIds" ? criteria?.yardOptions : undefined;
              return (
                <label key={field}>
                  {legacyCriteriaLabel(field)}
                  {yardOptions ? (
                    <select className="ui-input" required multiple value={(answers[field] || "").split(",").filter(Boolean)} disabled={busy}
                      onChange={(event) => setAnswer(Array.from(event.target.selectedOptions, ({ value }) => value).join(","))}>
                      {yardOptions.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                    </select>
                  ) : choices ? (
                    <select className="ui-input" required value={answers[field] ?? ""} disabled={busy}
                      onChange={(event) => setAnswer(event.target.value)}>
                      <option value="">Selecione</option>
                      {choices.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                    </select>
                  ) : (
                    <input required type={field === "email" ? "email" : "text"} className="ui-input" value={answers[field] ?? ""} disabled={busy} autoComplete="off"
                      onChange={(event) => setAnswer(event.target.value)} />
                  )}
                </label>
              );
            })}
          </div>
        ) : null}
        {pending.length && pending.some(({ id }) => results.get(id)?.needsSharedConfirmation) ? (
          <label><input type="checkbox" checked={confirm} disabled={busy} onChange={(event) => setConfirm(event.target.checked)} /> Confirmo o vínculo à conta já usada por outro pátio.</label>
        ) : null}
        {!batch && results.size ? <div role="status">{results.get(group[0]?.id ?? "")?.message}</div> : null}
        <div className="legacy-criteria-actions">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>{pending.length ? "Cancelar" : "Fechar"}</Button>
          {pending.length ? (
            <Button type="submit" disabled={busy || loading || optionError || !selected.length}>
              {busy ? "Completando…" : "Completar e entrar"}
            </Button>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}
