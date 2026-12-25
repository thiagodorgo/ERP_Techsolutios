import 'dart:io';
import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/expense_conflict_recovery.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'dart:ui' as ui;

import '../capturas/captura_helper.dart'
    show capturasDir, loadMaterialIcons, loadRoboto;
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
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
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

ThemeData _tema(AppThemeMode mode) => switch (mode) {
  AppThemeMode.light => ErpMobileTheme.light(),
  AppThemeMode.dark => ErpMobileTheme.dark(),
  AppThemeMode.highContrast => ErpMobileTheme.highContrast(),
};

/// Os botões e o selo não herdam a família no teste; no aparelho ela é a do
/// sistema. Força a Roboto para a captura sair com letra (não "quadradinhos"),
/// como o teste-modelo `b_requisitos_os_patio_app_test.dart`.
ThemeData _comRoboto(ThemeData base) {
  ButtonStyle comLetra(ButtonStyle? s) => (s ?? const ButtonStyle()).copyWith(
    textStyle: WidgetStatePropertyAll(
      (s?.textStyle?.resolve(const {}) ?? const TextStyle()).copyWith(
        fontFamily: 'Roboto',
      ),
    ),
  );
  return base.copyWith(
    filledButtonTheme: FilledButtonThemeData(
      style: comLetra(base.filledButtonTheme.style),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: comLetra(base.outlinedButtonTheme.style),
    ),
    chipTheme: base.chipTheme.copyWith(
      labelStyle: base.chipTheme.labelStyle?.copyWith(fontFamily: 'Roboto'),
    ),
    textButtonTheme: TextButtonThemeData(
      style: comLetra(base.textButtonTheme.style),
    ),
  );
}

Widget _wrap(
  InMemorySyncActionStore store, {
  ThemeData? theme,
  SyncQueueRepository? queue,
  ExpenseConflictRecovery? recovery,
}) {
  final router = GoRouter(
    initialLocation: '/sync',
    routes: [GoRoute(path: '/sync', builder: (_, _) => const SyncScreen())],
  );
  return ProviderScope(
    overrides: [
      syncActionStoreProvider.overrideWithValue(store),
      if (queue != null) syncQueueRepositoryProvider.overrideWithValue(queue),
      if (recovery != null)
        expenseConflictRecoveryProvider.overrideWithValue(recovery),
      currentSyncUserIdProvider.overrideWithValue('u2'),
      expenseSyncChannelOffProvider.overrideWithValue(false),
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
        theme: theme ?? ErpMobileTheme.light(),
        themeAnimationDuration: Duration.zero,
        routerConfig: router,
      ),
    ),
  );
}

void main() {
  test('resposta de colisão preserva conflito e referência remota', () async {
    final store = InMemorySyncActionStore();
    final queue = PersistentSyncQueueRepository(store);
    await queue.enqueue(
      SyncAction(
        clientActionId: 'item-reused',
        tenantId: _tenant,
        userId: 'u2',
        type: ExpenseSyncActionTypes.itemCreate,
        payload: const {
          'report_local_id': 'report-local-b',
          'report_id': 'report-b',
          'category_key': 'fuel',
          'spent_at': '2026-06-11T10:00:00.000Z',
          'amount': 120,
        },
        status: SyncStatus.pending,
        createdAt: DateTime.utc(2026, 6, 11),
      ),
    );
    final dio = Dio(BaseOptions(baseUrl: 'http://127.0.0.1:65438'));
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) {
          handler.resolve(
            Response(
              requestOptions: request,
              statusCode: 200,
              data: const {
                'data': {
                  'results': [
                    {
                      'clientActionId': 'item-reused',
                      'type': 'expense_item.create',
                      'status': 'conflict',
                      'resultRef': 'item-a',
                      'replayed': true,
                      'errorCode': 'payload_mismatch',
                    },
                  ],
                },
              },
            ),
          );
        },
      ),
    );
    await SyncReplayService(
      queue: queue,
      api: DioExpenseSyncBatchApi(dio),
      supportedActionTypes: ExpenseSyncActionTypes.backendSupported,
    ).replayTenant(_tenant);
    final before = (await store.load()).single;
    expect(before.status, SyncStatus.conflict);
    expect(before.payload['result_ref'], 'item-a');
  });

  testWidgets('despesa com chave de outro relatório não aceita versão alheia', (
    tester,
  ) async {
    final store = InMemorySyncActionStore([
      SyncAction(
        clientActionId: 'item-reused',
        tenantId: _tenant,
        userId: 'u2',
        type: ExpenseSyncActionTypes.itemCreate,
        payload: const {
          'report_local_id': 'report-local-b',
          'report_id': 'report-b',
          'result_ref': 'item-a',
          'amount': 120,
        },
        lastErrorCode: 'payload_mismatch',
        status: SyncStatus.conflict,
        createdAt: DateTime.utc(2026, 6, 11),
      ),
    ]);
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(_wrap(store));
    await tester.pumpAndSettle();
    expect(
      find.byKey(const Key('conflict-use-server-item-reused')),
      findsNothing,
    );
    final resend = find.byKey(const Key('conflict-resend-item-reused'));
    expect(resend, findsOneWidget);
    await tester.ensureVisible(resend);
    await tester.tap(resend);
    await tester.pumpAndSettle();
    final after = (await store.load()).single;
    expect(
      after.status,
      SyncStatus.conflict,
      reason: 'sem sessão e confirmação do servidor, preservar',
    );
    expect(after.clientActionId, 'item-reused');
  });

  testWidgets('colisão confirmada em outro relatório cria um único reenvio', (
    tester,
  ) async {
    final action = SyncAction(
      clientActionId: 'item-reused',
      tenantId: _tenant,
      userId: 'u2',
      type: ExpenseSyncActionTypes.itemCreate,
      payload: const {
        'local_id': 'item-local',
        'report_local_id': 'report-local-b',
        'report_id': 'report-b',
        'result_ref': 'item-a',
        expenseConflictRefActionKey: 'item-reused',
        expenseConflictRefValueKey: 'item-a',
        'amount': 120,
      },
      lastErrorCode: 'payload_mismatch',
      status: SyncStatus.conflict,
      createdAt: DateTime.utc(2026, 6, 11),
    );
    final store = InMemorySyncActionStore([action]);
    final queue = PersistentSyncQueueRepository(store);
    final dio = Dio(BaseOptions(baseUrl: 'http://127.0.0.1:65438'));
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) => handler.resolve(
          Response(
            requestOptions: request,
            statusCode: 200,
            data: const {
              'data': {'id': 'report-b', 'items': <Object>[]},
            },
          ),
        ),
      ),
    );
    final recovery = ExpenseConflictRecovery(
      queue: queue,
      client: dio,
      allowed: (_) => true,
      newId: () => 'nova-chave',
    );
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(_wrap(store, queue: queue, recovery: recovery));
    await tester.pumpAndSettle();
    final button = find.byKey(const Key('conflict-resend-item-reused'));
    expect(button, findsOneWidget);
    await tester.ensureVisible(button);
    await tester.tap(button);
    await tester.pumpAndSettle();
    final after = (await store.load()).single;
    expect(after.clientActionId, 'nova-chave');
    expect(after.status, SyncStatus.pending);
    expect(after.payload['local_id'], 'item-local');
    expect(after.payload.containsKey('result_ref'), isFalse);
  });

  // A Roboto e os ícones do Material são carregados fora do zone FakeAsync do
  // `testWidgets` (senão o `FontLoader.load()` real nunca conclui e o teste
  // trava), como no teste-modelo `b_requisitos_os_patio_app_test.dart`.
  setUpAll(() async {
    await loadRoboto();
    await loadMaterialIcons();
  });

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

  testWidgets(
    'captura da tela nos 3 temas, com Roboto (só quando ERP_CAPTURAS_DIR está definida)',
    (tester) async {
      final dir = capturasDir;
      if (dir == null) return;

      tester.view.physicalSize = const Size(390, 812);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      for (final mode in AppThemeMode.values) {
        await tester.pumpWidget(
          _wrap(
            InMemorySyncActionStore([_stalledCreate()]),
            theme: _comRoboto(_tema(mode)),
          ),
        );
        await tester.pumpAndSettle();

        final boundary = tester.renderObject<RenderRepaintBoundary>(
          find.byKey(_capturaKey),
        );
        await tester.runAsync(() async {
          final image = await boundary.toImage(pixelRatio: 2);
          final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
          image.dispose();
          await Directory(dir).create(recursive: true);
          await File(
            '$dir/os-encalhada-tentar-de-novo-${mode.name}.png',
          ).writeAsBytes(bytes!.buffer.asUint8List());
        });
      }
    },
  );
}
