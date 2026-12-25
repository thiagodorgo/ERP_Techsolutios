import assert from "node:assert/strict";
import test from "node:test";

import { chequeErrorMessage } from "../src/modules/finance/cheques/cheque-errors";
import { describeReboqueError } from "../src/modules/fleet/reboques/reboques.adapter";
import { processExitErrorMessage } from "../src/modules/patios/processes/processes.service";
import { supplierSubmitErrorMessage } from "../src/modules/registry/suppliers/components/SupplierFormModal";
import { interpretAccessGrantError, interpretUserSubmitError } from "../src/modules/users/users.adapter";
import { interpretAccessScopeSaveError } from "../src/modules/users/users.service";
import { ApiError } from "../src/services/api/client";

const generic = "Não foi possível concluir a operação.";
const conflict = "Conflito de dados. Recarregue e tente novamente.";
const cases: readonly [string, string, () => string, string][] = [
  ["title_yard_pending", "O título deste cheque está sem pátio. Peça a quem vê a empresa inteira para definir o pátio do título.", () => chequeErrorMessage(new ApiError(422, generic, "CHEQUE_UNPROCESSABLE", "title_yard_pending")), "Não foi possível concluir. Nada foi alterado; tente de novo."],
  ["last_org_wide_admin", "Esta pessoa é a única que administra a empresa inteira. Dê esse acesso a outra pessoa antes de alterar seu cadastro.", () => interpretUserSubmitError(new ApiError(409, conflict, "CONFLICT", "last_org_wide_admin"), "update").message, conflict],
  ["last_org_wide_admin no alcance", "Esta pessoa é a única que administra a empresa inteira. Dê esse acesso a outra pessoa antes de alterar seu acesso.", () => interpretAccessScopeSaveError(new ApiError(409, conflict, "CONFLICT", "last_org_wide_admin")).message, "Não foi possível salvar o escopo de acesso."],
  ["confirmed_debt_amount_invalid", "O valor do débito conferido não é válido. Confira o valor e informe até duas casas decimais.", () => processExitErrorMessage("confirmed_debt_amount_invalid", 400), "Confira os dados da saída: algum campo não foi aceito."],
  ["access_scope_requires_yard_or_branch", "Mantenha pelo menos um pátio ou filial vinculado ao fornecedor.", () => supplierSubmitErrorMessage(new ApiError(422, generic, "SUPPLIER_INVALID", "access_scope_requires_yard_or_branch")), generic],
  ["supplier_incomplete", "Informe o documento e pelo menos um contato: telefone ou e-mail.", () => supplierSubmitErrorMessage(new ApiError(422, generic, "SUPPLIER_INVALID", "supplier_incomplete")), generic],
  ["provider_vehicle_incomplete", "Confira o fornecedor e o pátio. No cadastro novo, informe também a validade da autorização.", () => describeReboqueError(new ApiError(422, generic, "PROVIDER_VEHICLE_UNPROCESSABLE", "provider_vehicle_incomplete"), "falha"), generic],
  ["branch_yard_mismatch", "A filial não corresponde ao pátio informado. Escolha uma filial do pátio selecionado.", () => describeReboqueError(new ApiError(422, generic, "PROVIDER_VEHICLE_UNPROCESSABLE", "branch_yard_mismatch"), "falha"), generic],
  ["scope_type_not_allowed", "Ao criar a pessoa, escolha empresa inteira, filial ou pátio. Outros locais podem ser escolhidos depois, na edição.", () => interpretUserSubmitError(new ApiError(422, generic, "UNPROCESSABLE_ENTITY", "scope_type_not_allowed")).message, generic],
  ["scope_type_not_allowed ao dar acesso", "Ao criar a pessoa, escolha empresa inteira, filial ou pátio. Outros locais podem ser escolhidos depois, na edição.", () => interpretAccessGrantError(new ApiError(422, generic, "UNPROCESSABLE_ENTITY", "scope_type_not_allowed")), "Não foi possível dar acesso agora. Nada foi criado. Tente novamente."],
];
for (const [reason, expected, actual, fallback] of cases) {
  test(`recusa ${reason} tem orientação própria sem a genérica`, () => {
    const message = actual();
    assert.equal(message, expected);
    assert.notEqual(message, fallback);
    assert.doesNotMatch(message, /(?:title_yard_pending|last_org_wide_admin|confirmed_debt_amount_invalid|access_scope_requires_yard_or_branch|supplier_incomplete|provider_vehicle_incomplete|branch_yard_mismatch|scope_type_not_allowed)/);
  });
}
