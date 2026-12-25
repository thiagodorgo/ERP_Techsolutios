import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { ChargeCommentsService, toChargeCommentDto, type ChargeComment } from "../src/modules/charging/charge.comments.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { parseChassis } from "../src/modules/impound/impound.validators.js";

const actor: ChargeActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create"] };
const processId = randomUUID();
const card = "4111 1111 1111 1111"; // Número público de exemplo.
const barcode = card.replaceAll(" ", "").repeat(3);
const comment = (body: string): ChargeComment => ({
  id: randomUUID(), tenantId: actor.tenantId, processId, chargeId: null,
  authorUserId: actor.userId, authorName: "Operador", body, alert: false, createdAt: new Date(0),
});

const table: ReadonlyArray<readonly [string, string, string]> = [
  ["cartão com espaços", `Informado ${card}.`, "Informado •••• 1111."],
  ["cartão sem separador", "Informado 4111111111111111.", "Informado •••• 1111."],
  ["cartão com pontos", "Informado 4111.1111.1111.1111.", "Informado •••• 1111."],
  ["cartão com traços", "Informado 4111-1111-1111-1111.", "Informado •••• 1111."],
  ["placa", "Placa ABC1D23", "Placa ABC1D23"],
  ["CPF", "CPF 123.456.789-09", "CPF 123.456.789-09"],
  ["CNPJ", "CNPJ 12.345.678/0001-90", "CNPJ 12.345.678/0001-90"],
  ["telefone", "Telefone (11) 99999-9999", "Telefone (11) 99999-9999"],
  ["chassi", "Chassi 9BWZZZ377VT004251", "Chassi 9BWZZZ377VT004251"],
  ["boleto 44", `Boleto ${barcode.slice(0, 44)}`, `Boleto ${barcode.slice(0, 44)}`],
  ["boleto 47", `Boleto ${barcode.slice(0, 47)}`, `Boleto ${barcode.slice(0, 47)}`],
  ["boleto 48", `Boleto ${barcode}`, `Boleto ${barcode}`],
  ["processo CNJ", "Processo 0000000-00.0000.0.00.0000", "Processo 0000000-00.0000.0.00.0000"],
  ["chave Pix", "Pix chave@example.invalid", "Pix chave@example.invalid"],
];

for (const [name, input, expected] of table) {
  test(`T-CARTAO tabela: ${name}`, () => {
    assert.equal(toChargeCommentDto(comment(input)).body, expected);
  });
}

test("T-CARTAO criação mascara antes de chamar o repositório e responde sem recusar", async () => {
  const rows: ChargeComment[] = [];
  const repository = {
    async processExists() { return true; },
    async chargeBelongsToProcess() { return true; },
    async list() { return rows; },
    async create(input: Omit<ChargeComment, "id" | "authorName" | "createdAt">) {
      const row = { ...input, id: randomUUID(), authorName: "Operador", createdAt: new Date(0) };
      rows.push(row);
      return row;
    },
  };
  const service = new ChargeCommentsService(repository, async () => ({}));
  const response = await service.create(actor, processId, { body: `  Pagamento ${card}  ` });
  assert.equal(rows[0]?.body, "Pagamento •••• 1111");
  assert.equal(response.body, "Pagamento •••• 1111");
});

test("T-CARTAO comentário antigo sai mascarado sem alterar o repositório", async () => {
  const stored = comment(`Antigo ${card}`);
  const repository = {
    async processExists() { return true; },
    async chargeBelongsToProcess() { return true; },
    async list() { return [stored]; },
    async create(input: Omit<ChargeComment, "id" | "authorName" | "createdAt">) {
      return { ...input, id: randomUUID(), authorName: "Operador", createdAt: new Date(0) };
    },
  };
  const service = new ChargeCommentsService(repository, async () => ({}));
  const response = await service.list(actor, processId);
  assert.equal(response[0]?.body, "Antigo •••• 1111");
  assert.equal(stored.body, `Antigo ${card}`);
});

// O cadastro atual aceita a mesma sequência pública também como chassi: o texto solto não informa qual é.
test("T-CARTAO colisão: cartão público também é aceito como chassi", () => {
  const digits = card.replaceAll(" ", "");
  assert.equal(parseChassis(digits), digits);
});
