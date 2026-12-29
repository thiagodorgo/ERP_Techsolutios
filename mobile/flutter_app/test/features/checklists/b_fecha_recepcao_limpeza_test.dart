// B-FECHA-RECEPCAO-TELA (G-01) — campo apagado tem de ser apagado no servidor,
// e rascunho que o servidor não aplicou não sai da fila. O servidor falso
// imita a regra real: `body.paint_state ?? body.paintState`, e `null` com a
// outra chave ausente é "campo não enviado".
import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_reception_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_reception_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_reception_draft.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart';

const _campos = [
  YardReceptionField.bodyworkState,
  YardReceptionField.paintState,
  YardReceptionField.tiresState,
  YardReceptionField.internalObjects,
  YardReceptionField.missingEquipment,
];

/// Grava como o servidor: `null` não mexe, texto vazio limpa.
Dio _servidor(Map<String, String?> gravado, {bool ignora = false}) => Dio()
  ..interceptors.add(
    InterceptorsWrapper(
      onRequest: (pedido, handler) {
        final corpo = Map<String, dynamic>.from(pedido.data as Map);
        for (final campo in YardReceptionField.values) {
          final valor = corpo[campo.requestKey] ?? corpo[campo.name];
          if (valor == null || ignora) continue;
          gravado[campo.name] = valor == '' ? null : valor as String;
        }
        handler.resolve(
          Response(
            requestOptions: pedido,
            data: {
              'data': {'processId': 'p1', ...gravado, 'draftRevision': 'r2'},
            },
          ),
        );
      },
    ),
  );

YardReceptionStore _fila(AppDatabase db, Dio cliente) => YardReceptionStore(
  db,
  YardReceptionApi(cliente),
  tenantId: 'org-a',
  userId: 'user-a',
  isCurrentSession: () => true,
);

final _lido = YardReceptionDraft.fromResponse('p1', 'r1', {'processId': 'p1'});

void main() {
  for (final campo in _campos) {
    for (final limpeza in <String?>[null, '']) {
      test('apagar ${campo.name} (${limpeza == null ? 'null' : 'vazio'}) '
          'apaga no servidor e só então sai da fila', () async {
        final db = AppDatabase.openInMemory();
        addTearDown(db.close);
        final gravado = <String, String?>{campo.name: 'Antigo'};
        final fila = _fila(db, _servidor(gravado));
        await fila.enqueue(_lido, {campo: limpeza});
        await fila.flush('org-a');
        expect(gravado[campo.name], isNull);
        expect(await fila.pending('p1'), isEmpty);
      });
    }

    test('200 com o valor antigo em ${campo.name} mantém o rascunho', () async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      final gravado = <String, String?>{campo.name: 'Antigo'};
      final fila = _fila(db, _servidor(gravado, ignora: true));
      await fila.enqueue(_lido, {campo: 'Novo'});
      await fila.enqueue(_lido, {campo: ''});
      await fila.flush('org-a');
      final restam = await fila.pending('p1');
      expect(restam.map((e) => e.changes[campo]), ['Novo', '']);
      expect(await fila.hasPending(), isTrue);
    });
  }

  test('a passada de um minuto envia quem só tem a recepção na fila', () async {
    TestWidgetsFlutterBinding.ensureInitialized();
    final db = AppDatabase.openInMemory();
    final gravado = <String, String?>{};
    final fila = YardReceptionStore(
      db,
      YardReceptionApi(_servidor(gravado)),
      tenantId: aparTenant,
      userId: aparUser,
      isCurrentSession: () => true,
    );
    final container = ProviderContainer(
      overrides: [
        authStateProvider.overrideWith(AparFakeAuth.new),
        bootstrapSessionProvider.overrideWith(
          (_) async => aparSession(send: false),
        ),
        appDatabaseProvider.overrideWithValue(db),
        yardReceptionStoreProvider.overrideWithValue(fila),
        networkStatusProvider.overrideWith(_Online.new),
      ],
    );
    addTearDown(() async {
      container.dispose();
      await db.close();
    });
    await container.read(authStateProvider.future);
    await container.read(bootstrapSessionProvider.future);

    await fila.enqueue(_lido, {YardReceptionField.paintState: 'Riscada'});
    await container.read(autoSyncCoordinatorProvider.notifier).syncIfPending();

    expect(gravado['paintState'], 'Riscada');
    expect(await fila.hasPending(), isFalse);
  });
}

class _Online extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.online;
}
