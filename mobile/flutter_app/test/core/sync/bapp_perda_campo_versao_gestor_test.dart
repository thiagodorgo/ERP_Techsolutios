// B-APP-PERDA-DE-CAMPO, parte 2 — "Versão do gestor" só existe quando o servidor devolveu a versão dele.
// Criação em conflito SEM versão do servidor só oferece "Enviar de novo": aceitar a "Versão do gestor"
// encerraria o único envio e o item sumiria do aparelho (ou, em dinheiro, ficaria "sincronizado" sem
// nunca ter chegado). A lista de tipos de criação é FECHADA: família nova tem de ser listada de propósito.

// ignore_for_file: depend_on_referenced_packages
import 'dart:io';

import 'package:analyzer/dart/analysis/utilities.dart';
import 'package:analyzer/dart/ast/ast.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_routing.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_conflict_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:flutter_test/flutter_test.dart';

SyncAction _conflict(String type, {Map<String, Object?> payload = const {}}) =>
    SyncAction(
      clientActionId: 'cliente-a',
      tenantId: 'tenant-demo',
      type: type,
      payload: payload,
      status: SyncStatus.conflict,
      createdAt: DateTime.utc(2026, 12, 23, 12),
      retryCount: 1,
      lastErrorCode: 'CONFLICT',
      lastSafeError: 'Conflito remoto exige decisão manual.',
    );

// Todo tipo declarado no contrato precisa ser classificado deliberadamente.
// Entradas/saídas legadas de estoque não têm produtor nem rota de envio.
const _tiposSemProtecaoDeCriacao = <String>{
  WorkOrderSyncActionTypes.statusUpdate,
  WorkOrderSyncActionTypes.assign,
  WorkOrderSyncActionTypes.approvalRequest,
  WorkOrderSyncActionTypes.evidenceAttach,
  WorkOrderSyncActionTypes.unableToStart,
  WorkOrderSyncActionTypes.yardArrival,
  WorkOrderSyncActionTypes.towIntake,
  InventorySyncActionTypes.entryCreate,
  InventorySyncActionTypes.exitCreate,
  InventorySyncActionTypes.materialAdd,
  InventorySyncActionTypes.materialRemove,
  FieldDispatchSyncActionTypes.decision,
  // Retirar não cria nada: recusada, o gasto continua no relatório do servidor.
  ExpenseSyncActionTypes.itemWithdraw,
};

Set<String> _tiposNoContrato() {
  final source = File('lib/core/network/api_contracts.dart').readAsStringSync();
  final parsed = parseString(content: source, throwIfDiagnostics: true);
  final result = <String>{};
  var families = 0;
  for (final declaration
      in parsed.unit.declarations.whereType<ClassDeclaration>()) {
    if (!declaration.namePart.typeName.lexeme.endsWith('SyncActionTypes')) {
      continue;
    }
    families++;
    final body = declaration.body;
    if (body is! BlockClassBody) fail('Família sem corpo de constantes');
    for (final field in body.members.whereType<FieldDeclaration>()) {
      if (!field.isStatic || !field.fields.isConst) continue;
      for (final variable in field.fields.variables) {
        final value = variable.initializer;
        if (value is SetOrMapLiteral) continue;
        if (value is! SimpleStringLiteral) {
          fail(
            'Tipo não literal em ${declaration.namePart.typeName.lexeme}.${variable.name.lexeme}; classifique-o explicitamente.',
          );
        }
        expect(
          result.add(value.value),
          isTrue,
          reason: 'Tipo duplicado: ${value.value}',
        );
      }
    }
  }
  expect(families, greaterThan(0), reason: 'Fonte de tipos não foi lida');
  return result;
}

void main() {
  group('lista fechada de criações', () {
    test('todo tipo do contrato tem classificação de proteção', () {
      expect(
        creationActionTypes.intersection(_tiposSemProtecaoDeCriacao),
        isEmpty,
      );
      expect(
        {...creationActionTypes}..remove(yardRunCreateActionType),
        _tiposNoContrato().difference(_tiposSemProtecaoDeCriacao),
      );
      expect(
        _tiposNoContrato().difference({
          ...creationActionTypes,
          ..._tiposSemProtecaoDeCriacao,
        }),
        isEmpty,
      );
      // Uma rota de ação fora da classe de contrato também obriga
      // classificação explícita; a vistoria de pátio é a exceção conhecida.
      expect(
        {...syncActionRoutes.keys, yardRunCreateActionType},
        {...creationActionTypes, ..._tiposSemProtecaoDeCriacao},
      );
    });
    test('cobre exatamente as famílias de criação do mandato', () {
      expect(creationActionTypes, {
        WorkOrderSyncActionTypes.create,
        ExpenseSyncActionTypes.reportCreate,
        ExpenseSyncActionTypes.itemCreate,
        ExpenseSyncActionTypes.reportSubmit,
        ExpenseSyncActionTypes.receiptAttach,
        yardRunCreateActionType,
        ChecklistSyncActionTypes.runCreate,
        ChecklistSyncActionTypes.answerUpsert,
        ChecklistSyncActionTypes.runComplete,
        ChecklistSyncActionTypes.markerCreate,
        ChecklistSyncActionTypes.divergenceCreate,
        ChecklistSyncActionTypes.acknowledgementCreate,
        ChecklistSyncActionTypes.attachmentAttach,
        InventorySyncActionTypes.materialCorrectQuantity,
        EntryChargeSyncActionTypes.compositionCreate,
        EvidenceSyncActionTypes.workOrderPhoto,
        EvidenceSyncActionTypes.workOrderSignature,
        EvidenceSyncActionTypes.workOrderObservation,
        EvidenceSyncActionTypes.fieldPhoto,
        EvidenceSyncActionTypes.fieldSignature,
        EvidenceSyncActionTypes.fieldObservation,
      });
    });

    test('não criações (atualização/pedido/material) ficam FORA da lista', () {
      for (final type in const [
        WorkOrderSyncActionTypes.statusUpdate,
        WorkOrderSyncActionTypes.assign,
        WorkOrderSyncActionTypes.approvalRequest,
        WorkOrderSyncActionTypes.unableToStart,
        WorkOrderSyncActionTypes.yardArrival,
        WorkOrderSyncActionTypes.towIntake,
        WorkOrderSyncActionTypes.evidenceAttach,
        FieldDispatchSyncActionTypes.decision,
        InventorySyncActionTypes.materialAdd,
        InventorySyncActionTypes.materialRemove,
      ]) {
        expect(creationActionTypes.contains(type), isFalse, reason: type);
        // E mantêm "Versão do gestor" num conflito.
        final action = _conflict(type);
        expect(isCreationWithoutServerVersion(action), isFalse, reason: type);
        expect(
          resolveConflictAction(action, ConflictChoice.useServer).status,
          SyncStatus.synced,
          reason: type,
        );
      }
    });
  });

  group('criação sem versão do servidor', () {
    for (final type in creationActionTypes) {
      test('$type → só "Enviar de novo"; useServer recusa', () {
        // Sem `result_ref` nem `conflict_server_id`: o servidor não devolveu versão.
        final action = _conflict(type);
        expect(isCreationWithoutServerVersion(action), isTrue, reason: type);
        expect(
          resolveConflictAction(action, ConflictChoice.useServer),
          same(action),
          reason: type,
        );
        expect(
          resolveConflictAction(action, ConflictChoice.keepMine).status,
          SyncStatus.pending,
          reason: type,
        );
      });

      test('$type → result_ref vazio/local também é "sem versão"', () {
        for (final payload in const [
          {'result_ref': ''},
          {'result_ref': '   '},
          {'result_ref': 'wo-local-9'},
          {'result_ref': 'WO-LOCAL-9'},
          {'result_ref': 7},
        ]) {
          final action = _conflict(type, payload: payload);
          expect(
            isCreationWithoutServerVersion(action),
            isTrue,
            reason: '$type $payload',
          );
        }
      });
    }
  });

  group('criação COM versão do servidor', () {
    test('OS: result_ref real devolve a versão → useServer vira synced', () {
      final action = _conflict(
        WorkOrderSyncActionTypes.create,
        payload: {'result_ref': 'os-9'},
      );
      expect(isCreationWithoutServerVersion(action), isFalse);
      expect(
        resolveConflictAction(action, ConflictChoice.useServer).status,
        SyncStatus.synced,
      );
    });

    test('vistoria: conflict_server_id real devolve a versão', () {
      final action = _conflict(
        yardRunCreateActionType,
        payload: {'conflict_server_id': 'run-9'},
      );
      expect(isCreationWithoutServerVersion(action), isFalse);
      expect(
        resolveConflictAction(action, ConflictChoice.useServer).status,
        SyncStatus.synced,
      );
    });

    test('despesa: referência não prova o relatório nem o item', () {
      final creations = {...ExpenseSyncActionTypes.supported}
        ..remove(ExpenseSyncActionTypes.itemWithdraw);
      for (final type in creations) {
        final action = _conflict(type, payload: {'result_ref': 'srv-rel-1'});
        expect(isCreationWithoutServerVersion(action), isTrue, reason: type);
        expect(
          resolveConflictAction(action, ConflictChoice.useServer),
          same(action),
          reason: type,
        );
      }
    });
  });

  test(
    'retirada recusada: a versão do gestor mantém o gasto e libera a fila',
    () {
      final action = _conflict(ExpenseSyncActionTypes.itemWithdraw);
      expect(isCreationWithoutServerVersion(action), isFalse);
      expect(
        resolveConflictAction(action, ConflictChoice.useServer).status,
        SyncStatus.synced,
      );
    },
  );

  group('ação sem conflito', () {
    test('fora de conflict, o predicado é falso mesmo para criação', () {
      final action = _conflict(
        WorkOrderSyncActionTypes.create,
      ).copyWith(status: SyncStatus.pending);
      expect(isCreationWithoutServerVersion(action), isFalse);
    });
  });
}
