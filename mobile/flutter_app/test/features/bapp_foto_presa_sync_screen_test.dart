import '../capturas/captura_helper.dart' show loadMaterialIcons, loadRoboto;
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

const _tenant = 'tenant-demo';

// B-FOTO-PRESA (#1165) — a foto de OS sem id remoto aparece como pendente na
// tela de sincronização COM o motivo em linguagem simples; a foto já ligada à
// OS não mostra esse aviso.

SyncAction _foto({required bool comOS}) => SyncAction(
  clientActionId: comOS ? 'ev-ligada' : 'ev-presa',
  tenantId: _tenant,
  userId: 'u2',
  type: EvidenceSyncActionTypes.workOrderPhoto,
  payload: {
    'local_id': 'wo-local-1',
    'local_evidence_id': comOS ? 'ev-ligada' : 'ev-presa',
    'kind': 'photo',
    'file_name': 'f.jpg',
    'content_type': 'image/jpeg',
    'size_bytes': 4,
    if (comOS) 'work_order_id': 'srv-1',
  },
  status: SyncStatus.pending,
  createdAt: DateTime.utc(2026, 11, 8, 12),
);

Widget _wrap(InMemorySyncActionStore store) {
  final router = GoRouter(
    initialLocation: '/sync',
    routes: [GoRoute(path: '/sync', builder: (_, _) => const SyncScreen())],
  );
  return ProviderScope(
    overrides: [
      syncActionStoreProvider.overrideWithValue(store),
      currentSyncUserIdProvider.overrideWithValue('u2'),
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      workOrderLocalStoreProvider.overrideWithValue(
        InMemoryWorkOrderLocalStore(),
      ),
      bootstrapSessionProvider.overrideWith((_) async => devBootstrapSession),
    ],
    child: MaterialApp.router(
      debugShowCheckedModeBanner: false,
      theme: ErpMobileTheme.light(),
      themeAnimationDuration: Duration.zero,
      routerConfig: router,
    ),
  );
}

void main() {
  setUpAll(() async {
    await loadRoboto();
    await loadMaterialIcons();
  });

  testWidgets(
    'foto de OS sem confirmação aparece pendente com o motivo em linguagem simples',
    (tester) async {
      await tester.pumpWidget(
        _wrap(InMemorySyncActionStore([_foto(comOS: false)])),
      );
      await tester.pumpAndSettle();

      expect(find.text('Foto da OS'), findsOneWidget);
      expect(
        find.text('Aguardando a confirmação da OS para enviar a foto.'),
        findsOneWidget,
      );
      expect(find.text('Pendente'), findsWidgets);
    },
  );

  testWidgets('foto já ligada à OS não mostra o aviso de espera', (
    tester,
  ) async {
    await tester.pumpWidget(
      _wrap(InMemorySyncActionStore([_foto(comOS: true)])),
    );
    await tester.pumpAndSettle();

    expect(find.text('Foto da OS'), findsOneWidget);
    expect(
      find.text('Aguardando a confirmação da OS para enviar a foto.'),
      findsNothing,
    );
  });
}
