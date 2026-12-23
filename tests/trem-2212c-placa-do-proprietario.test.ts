// Trem 2212c — união do #1097 (carga do sistema antigo) com o #1105 (reenvio da entrada) na consulta do proprietário pela
// placa. Cada PR tinha a sua regra; aqui se prova a regra única, nos casos em que uma delas, sozinha, erraria.
import assert from "node:assert/strict";
import test from "node:test";

import { pickPlatePassage } from "../src/modules/impound/impound.repository.js";
import type { ImpoundProcess, ImpoundStatus } from "../src/modules/impound/impound.types.js";

type Passage = { readonly status: ImpoundStatus; readonly entered?: string; readonly declared?: string; readonly created?: string; readonly voided?: string };

const day = (text: string | undefined): Date | undefined => (text === undefined ? undefined : new Date(`${text}T12:00:00.000Z`));
const passage = (id: string, data: Passage): ImpoundProcess => ({
  id, status: data.status, enteredAt: day(data.entered), declaredEnteredAt: day(data.declared),
  createdAt: day(data.created ?? "2026-11-18"), voidedAt: day(data.voided),
}) as unknown as ImpoundProcess;

/** A escolha não pode depender da ordem em que o banco devolve as linhas. */
function seen(...passages: ImpoundProcess[]): string | undefined {
  const [first, second] = [pickPlatePassage(passages), pickPlatePassage([...passages].reverse())];
  assert.equal(first?.id, second?.id, "a ordem de leitura não muda a escolha");
  return first?.id;
}

test("placa do proprietário: o anulado nunca aparece, nem quando é o mais novo ou o único", () => {
  const closed = passage("liberado", { status: "RELEASED", entered: "2026-01-10" });
  const voided = passage("anulado", { status: "CANCELLED", entered: "2026-12-01", created: "2026-12-01", voided: "2026-12-02" });
  assert.equal(seen(closed, voided), "liberado");
  assert.equal(seen(voided), undefined);
});

test("placa do proprietário: entre abertos vale o que chegou ao pátio, mesmo com entrada declarada mais nova no que está a caminho", () => {
  const parked = passage("no-patio", { status: "ACTIVE_CUSTODY", entered: "2026-02-01", created: "2026-02-01" });
  const onTheWay = passage("a-caminho", { status: "IN_REMOVAL", declared: "2026-12-10", created: "2026-12-10" });
  assert.equal(seen(parked, onTheWay), "no-patio");
  assert.equal(seen(onTheWay, passage("encerrado", { status: "RELEASED", entered: "2026-12-11" })), "a-caminho", "sem outro aberto, o que está a caminho vem antes do encerrado");
});

test("placa do proprietário: depois vale a entrada mais recente, e não a data em que o cadastro foi criado", () => {
  // A carga do sistema antigo cria tudo junto: o criado por último pode ser a passagem mais velha.
  const newer = passage("entrada-nova", { status: "ACTIVE_CUSTODY", declared: "2026-03-01", created: "2026-11-18" });
  const older = passage("entrada-velha", { status: "ACTIVE_CUSTODY", declared: "2020-03-01", created: "2026-11-19" });
  assert.equal(seen(newer, older), "entrada-nova");
  const closed = passage("encerrado-depois", { status: "RELEASED", declared: "2026-06-01" });
  assert.equal(seen(older, closed), "entrada-velha", "aberto vem antes do encerrado, mesmo com entrada mais antiga");
  assert.equal(seen(closed, passage("encerrado-antes", { status: "CLOSED", declared: "2021-06-01", created: "2026-12-01" })), "encerrado-depois");
});
