import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_stalled_resolver.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

const _tenant = 'tenant-demo';
const _capturaKey = Key('bapp-perda-captura');

SyncAction _stalledCreate() => SyncAction(
  clientActionId: 'create-1',
  tenantId: _tenant,
  userId: 'u2',
  type: WorkOrderSyncActionTypes.create,
  payload: const {
    'local_id': 'wo-local-1',
    'title': 'Instalação de ar-condicionado',
    'customer_name': 'Cliente Exemplo',
  },
  status: SyncStatus.failed,
  createdAt: DateTime.utc(2026, 11, 8, 12),
  retryCount: kSyncMaxRetry,
  lastErrorCode: 'NETWORK_ERROR',
  lastSafeError: 'Falha de conexão. Tente novamente.',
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
    child: RepaintBoundary(
      key: _capturaKey,
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        routerConfig: router,
      ),
    ),
  );
}

void main() {
  testWidgets(
    'criação de OS encalhada oferece só "Tentar de novo" e diz que fica guardada',
    (tester) async {
      final store = InMemorySyncActionStore([_stalledCreate()]);
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(_wrap(store));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('stalled-retry-create-1')), findsOneWidget);
      expect(find.byKey(const Key('stalled-discard-create-1')), findsNothing);
      expect(
        find.textContaining(
          'Esta OS não pode ser descartada: fica guardada neste aparelho até ser enviada.',
        ),
        findsOneWidget,
      );
    },
  );

  testWidgets('captura da tela (só quando ERP_CAPTURAS_DIR está definida)', (
    tester,
  ) async {
    final capturasDir = Platform.environment['ERP_CAPTURAS_DIR'];
    if (capturasDir == null || capturasDir.isEmpty) return;

    final store = InMemorySyncActionStore([_stalledCreate()]);
    tester.view.physicalSize = const Size(390, 812);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(_wrap(store));
    await tester.pumpAndSettle();

    final boundary = tester.renderObject<RenderRepaintBoundary>(
      find.byKey(_capturaKey),
    );
    await tester.runAsync(() async {
      final image = await boundary.toImage(pixelRatio: 2);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      image.dispose();
      await Directory(capturasDir).create(recursive: true);
      await File(
        '$capturasDir/os-encalhada-tentar-de-novo.png',
      ).writeAsBytes(bytes!.buffer.asUint8List());
    });
  });
}
