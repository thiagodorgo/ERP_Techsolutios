import { useAuth } from "../../../../providers/AuthProvider";
import { getYard } from "../../../patios/yards/yards.service";
import type { FinancialAccount } from "../../accounts/financial-accounts.types";
import { useFinanceApiContext } from "../../accounts/useFinancialAccounts";
import { useServerRead } from "../../useServerRead";

export function entryYardSelectionRequired(account: FinancialAccount | undefined): boolean {
  return account?.hasMoreYards === true || (account?.yardIds?.length ?? 0) > 1;
}

export function EntryYardField({
  yardIds,
  value,
  disabled,
  onChange,
}: {
  readonly yardIds: readonly string[];
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (yardId: string) => void;
}) {
  const { session } = useAuth();
  const { context, ready } = useFinanceApiContext();
  const key = JSON.stringify([context.tenantId, session?.user.id, yardIds]);
  const yards = useServerRead(key, async () => {
    const linked = await Promise.all(yardIds.map((id) => getYard(context, id)));
    return linked.flatMap((yard) => yard?.active ? [{ id: yard.id, name: yard.name }] : []);
  }, ready);

  if (yards.status === "forbidden") return <p role="status">Seu perfil não pode consultar os pátios desta conta.</p>;
  if (yards.status === "error") return (
    <div role="alert">
      Não foi possível consultar os pátios desta conta.{" "}
      <button className="pat-btn" type="button" onClick={() => void yards.refresh()}>Tentar novamente</button>
    </div>
  );
  if (yards.status === "loading") return <p role="status">Carregando pátios…</p>;
  if (!yards.data?.length) return <p role="status">Nenhum pátio desta conta está disponível para você.</p>;

  return (
    <label className="ui-field">
      <span>Pátio</span>
      <select className="ui-input" name="patio" value={value} disabled={disabled} required onChange={(event) => onChange(event.target.value)}>
        <option value="">Escolha o pátio</option>
        {yards.data.map((yard) => <option key={yard.id} value={yard.id}>{yard.name}</option>)}
      </select>
    </label>
  );
}
