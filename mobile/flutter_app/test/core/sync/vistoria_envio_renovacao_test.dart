import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../support/location_gate_test_support.dart';

/// A renovação do acesso cai enquanto a passada lê a fila.
class _Fila extends InMemorySyncQueueRepository {
  void Function()? aoLer;

  @override
  Future<List<SyncAction>> pendingForTenant(String tenantId) async {
    final pendentes = await super.pendingForTenant(tenantId);
    final renovar = aoLer;
    aoLer = null;
    renovar?.call();
    return pendentes;
  }
}

class _Lote implements ChecklistSyncBatchApi {
  _Lote(this.enviados);

  final List<String> enviados;

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    enviados.addAll(actions.map((a) => a.clientActionId));
    return [
      for (final a in actions)
        SyncActionResult(clientActionId: a.clientActionId, status: 'processed'),
    ];
  }
}

class _Acesso extends Notifier<int> {
  @override
  int build() => 0;

  void renovar() => state++;
}

final _acesso = NotifierProvider<_Acesso, int>(_Acesso.new);

void main() {
  test('acesso renovado no meio do envio da vistoria não derruba a passada '
      'e a resposta segue na próxima', () async {
    final world = GateWorld(accepted: true)..signIn();
    final db = AppDatabase.openInMemory();
    addTearDown(db.close);
    final fila = _Fila();
    final enviados = <String>[];
    final container = ProviderContainer(
      overrides: [
        ...world.overrides,
        appDatabaseProvider.overrideWithValue(db),
        replaySyncQueueRepositoryProvider.overrideWithValue(fila),
        checklistSyncBatchApiProvider.overrideWith((ref) {
          ref.watch(_acesso);
          // Cliente novo a cada renovação, como no app.
          return _Lote(enviados);
        }),
      ],
    );
    addTearDown(container.dispose);
    await container.read(authStateProvider.future);
    await fila.enqueue(
      SyncAction(
        clientActionId: 'resposta',
        tenantId: gateTenant,
        userId: gateUser,
        type: ChecklistSyncActionTypes.answerUpsert,
        payload: const {
          'server_run_id': 'run-servidor',
          'item_key': 'pneus',
          'value': 'ok',
        },
        status: SyncStatus.pending,
        retryCount: 0,
        createdAt: DateTime.utc(2026, 12, 30),
      ),
    );
    fila.aoLer = () {
      container.read(_acesso.notifier).renovar();
      container.read(checklistSyncReplayServiceProvider);
    };

    final interrompida = await container
        .read(checklistSyncReplayServiceProvider)
        .replayTenant(gateTenant);
    expect(interrompida.synced, isEmpty);
    expect(interrompida.failed, isEmpty);
    expect(enviados, isEmpty);
    final guardada = (await fila.pendingForTenant(gateTenant)).single;
    expect(guardada.status, SyncStatus.pending);
    expect(guardada.retryCount, 0);

    await container
        .read(checklistSyncReplayServiceProvider)
        .replayTenant(gateTenant);
    expect(enviados, ['resposta']);
    expect(await fila.pendingForTenant(gateTenant), isEmpty);
  });
}
