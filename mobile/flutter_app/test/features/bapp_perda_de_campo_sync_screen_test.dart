import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import '../capturas/captura_helper.dart'
    show capturasDir, loadMaterialIcons, loadRoboto;
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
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
}) {
  final router = GoRouter(
    initialLocation: '/sync',
    routes: [GoRoute(path: '/sync', builder: (_, _) => const SyncScreen())],
  );
  return ProviderScope(
    overrides: [
      syncActionStoreProvider.overrideWithValue(store),
      if (queue != null) syncQueueRepositoryProvider.overrideWithValue(queue),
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
        theme: theme ?? ErpMobileTheme.light(),
        themeAnimationDuration: Duration.zero,
        routerConfig: router,
      ),
    ),
  );
}

class _FilaControlada implements SyncQueueRepository {
  Completer<List<SyncAction>> resposta = Completer<List<SyncAction>>();
  int leituras = 0;
  @override
  Future<List<SyncAction>> actionsForTenant(String tenantId) {
    leituras++;
    return resposta.future;
  }

  @override
  Future<List<SyncAction>> pendingForTenant(String tenantId) async => [];
  @override
  Future<void> enqueue(SyncAction action) async {}
  @override
  Future<void> update(SyncAction action) async {}
}

void main() {
  testWidgets('fila carrega, informa erro e permite nova leitura', (
    tester,
  ) async {
    final queue = _FilaControlada();
    await tester.pumpWidget(_wrap(InMemorySyncActionStore(), queue: queue));
    await tester.pumpAndSettle();
    expect(queue.leituras, greaterThan(0));
    expect(find.text('Carregando fila...'), findsOneWidget);
    expect(find.text('Fila vazia'), findsNothing);
    queue.resposta.completeError(StateError('falha de leitura'));
    await tester.pumpAndSettle();
    expect(find.text('Não foi possível carregar a fila.'), findsOneWidget);
    expect(find.text('Fila vazia'), findsNothing);
    queue.resposta = Completer<List<SyncAction>>();
    await tester.tap(find.text('Tentar novamente'));
    await tester.pump();
    expect(find.text('Carregando fila...'), findsOneWidget);
    queue.resposta.complete([]);
    await tester.pumpAndSettle();
    expect(find.text('Fila vazia'), findsOneWidget);
  });

  testWidgets('indicador de rede distingue os quatro estados', (tester) async {
    await tester.pumpWidget(_wrap(InMemorySyncActionStore()));
    await tester.pumpAndSettle();
    final container = ProviderScope.containerOf(
      tester.element(find.byType(SyncScreen)),
    );
    for (final (status, label) in [
      (NetworkStatus.unknown, 'Conexão desconhecida'),
      (NetworkStatus.checking, 'Verificando conexão'),
      (NetworkStatus.offline, 'Offline'),
      (NetworkStatus.online, 'Online'),
    ]) {
      container.read(networkStatusProvider.notifier).setStatus(status);
      await tester.pump();
      expect(
        find.byWidgetPredicate((w) => w is MobilePill && w.label == label),
        findsOneWidget,
      );
    }
  });

  for (final type in [
    ChecklistSyncActionTypes.runCreate,
    EntryChargeSyncActionTypes.compositionCreate,
    EvidenceSyncActionTypes.fieldPhoto,
  ]) {
    testWidgets('conflito de $type não é descrito como OS', (tester) async {
      final action = SyncAction(
        clientActionId: 'conflito',
        tenantId: _tenant,
        userId: 'u2',
        type: type,
        payload: const {},
        status: SyncStatus.conflict,
        createdAt: DateTime.utc(2026),
      );
      await tester.pumpWidget(_wrap(InMemorySyncActionStore([action])));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('O servidor não confirmou esta OS'),
        findsNothing,
      );
      expect(
        find.textContaining('O servidor não confirmou este registro'),
        findsOneWidget,
      );
    });
  }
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
