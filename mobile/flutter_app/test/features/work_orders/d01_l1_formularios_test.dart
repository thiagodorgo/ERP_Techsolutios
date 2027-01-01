import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/new_work_order_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_approval_request_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../capturas/captura_helper.dart';
import '../../support/mobile_access_test_support.dart';

const _session = BootstrapSession(
  activeTenant: TenantContext(
    tenantId: 'l1-org',
    displayName: 'Organização de teste',
  ),
  enabledModules: [],
  permissions: PermissionSet({
    'work_orders:read',
    'work_orders:create',
    'work_orders:update',
  }),
  user: AuthenticatedUser(
    userId: 'l1-campo',
    email: 'campo@example.test',
    tenantRole: 'field_technician',
    tenantRoles: ['field_technician'],
    scope: 'tenant',
  ),
);

class _Offline extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.offline;
}

class _World {
  final queue = InMemorySyncQueueRepository();
  late final repo = WorkOrderRepository(
    session: _session,
    syncQueue: queue,
    actionFactory: SyncActionFactory(),
    allowSeedOrders: false,
    localStore: InMemoryWorkOrderLocalStore([
      WorkOrder(
        localId: '1',
        serverId: 'srv-1',
        tenantId: 'l1-org',
        code: 'OS-1',
        title: 'Coleta',
        customerName: 'Cliente',
        serviceAddress: 'Rua de teste',
        status: WorkOrderStatus.inService,
        priority: WorkOrderPriority.normal,
        syncStatus: SyncStatus.synced,
        createdAt: DateTime(2027),
      ),
    ]),
  );
  Widget app(
    String initial, {
    bool offline = false,
    ThemeData? theme,
    double scale = 1,
  }) {
    final router = GoRouter(
      initialLocation: initial,
      routes: [
        GoRoute(
          path: '/work-orders',
          builder: (_, _) => const Scaffold(body: Text('Lista de OS')),
        ),
        GoRoute(
          path: '/work-orders/new',
          builder: (_, _) => const NewWorkOrderScreen(),
        ),
        GoRoute(
          path: '/work-orders/:id',
          builder: (_, s) =>
              Scaffold(body: Text('Detalhe ${s.pathParameters['id']}')),
        ),
        GoRoute(
          path: '/work-orders/:id/approval-request',
          builder: (_, _) =>
              const WorkOrderApprovalRequestScreen(workOrderId: '1'),
        ),
      ],
    );
    final baseTheme = theme ?? ErpMobileTheme.light();
    final actualFonts = baseTheme.copyWith(
      textTheme: baseTheme.textTheme.apply(fontFamily: 'Roboto'),
      chipTheme: baseTheme.chipTheme.copyWith(
        labelStyle: (baseTheme.chipTheme.labelStyle ?? const TextStyle())
            .copyWith(fontFamily: 'Roboto'),
      ),
    );
    return ProviderScope(
      overrides: [
        towMobileScreenOverride,
        bootstrapSessionProvider.overrideWith((_) async => _session),
        workOrderRepositoryProvider.overrideWithValue(repo),
        if (offline) networkStatusProvider.overrideWith(_Offline.new),
      ],
      child: RepaintBoundary(
        key: capturaKey,
        child: MaterialApp.router(
          debugShowCheckedModeBanner: false,
          theme: actualFonts,
          routerConfig: router,
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(
              context,
            ).copyWith(textScaler: TextScaler.linear(scale)),
            child: child!,
          ),
        ),
      ),
    );
  }
}

void main() {
  setUpAll(() async {
    await loadRoboto();
    if (capturasDir != null) {
      await loadMaterialIcons();
    }
  });
  for (final approval in [false, true]) {
    final path = approval
        ? '/work-orders/1/approval-request'
        : '/work-orders/new';
    final label = approval ? 'Motivo *' : 'Título *';
    testWidgets('L1-27 voltar vazio approval=$approval sai sem confirmar', (
      t,
    ) async {
      final world = _World();
      await t.pumpWidget(world.app(path));
      await t.pumpAndSettle();
      await t.tap(find.byIcon(Icons.arrow_back).first);
      await t.pumpAndSettle();
      expect(find.text('Descartar o que foi escrito?'), findsNothing);
      expect(find.text(approval ? 'Detalhe 1' : 'Lista de OS'), findsOneWidget);
      expect(await world.queue.actionsForTenant('l1-org'), isEmpty);
    });
    testWidgets(
      'L1-27 texto permanece após cancelar descarte approval=$approval',
      (t) async {
        final world = _World();
        await t.pumpWidget(world.app(path));
        await t.pumpAndSettle();
        await t.enterText(
          find.widgetWithText(TextField, label),
          'Trabalho escrito',
        );
        await t.tap(find.byIcon(Icons.arrow_back).first);
        await t.pumpAndSettle();
        expect(find.text('Descartar o que foi escrito?'), findsOneWidget);
        await t.tap(find.text('Continuar escrevendo'));
        await t.pumpAndSettle();
        expect(find.text('Trabalho escrito'), findsOneWidget);
        expect(find.text('Cancelar'), findsNothing);
        expect(await world.queue.actionsForTenant('l1-org'), isEmpty);
        await t.tap(find.byIcon(Icons.arrow_back).first);
        await t.pumpAndSettle();
        await t.tap(find.text('Descartar'));
        await t.pumpAndSettle();
        expect(
          find.text(approval ? 'Detalhe 1' : 'Lista de OS'),
          findsOneWidget,
        );
      },
    );
    for (final entry in {
      'claro': ErpMobileTheme.light(),
      'escuro': ErpMobileTheme.dark(),
      'contraste': ErpMobileTheme.highContrast(),
    }.entries) {
      testWidgets('L1 captura formulário approval=$approval ${entry.key}', (
        t,
      ) async {
        fixarTela(t, const Size(390, 812));
        await t.pumpWidget(_World().app(path, theme: entry.value, scale: 1.5));
        await t.pumpAndSettle();
        expect(t.takeException(), isNull);
        if (capturasDir != null) {
          await capturar(
            t,
            'formulario-${approval ? 'aprovacao' : 'nova-os'}-${entry.key}-390-150',
            pixelRatio: 1,
          );
        }
      });
    }
  }
  for (final offline in [false, true]) {
    testWidgets('L1-26 Nova OS aviso só sem internet=$offline', (t) async {
      await t.pumpWidget(_World().app('/work-orders/new', offline: offline));
      await t.pumpAndSettle();
      expect(
        find.text('Sem internet · fica guardada no aparelho'),
        offline ? findsOneWidget : findsNothing,
      );
      expect(find.text('Dados da OS'), findsNothing);
    });
  }
  testWidgets('L1-28 aprovação guardada mantém payload e saída para a OS', (
    t,
  ) async {
    final world = _World();
    await t.pumpWidget(world.app('/work-orders/1/approval-request'));
    await t.pumpAndSettle();
    await t.enterText(
      find.widgetWithText(TextField, 'Motivo *'),
      'Pedido de teste',
    );
    await t.ensureVisible(find.text('Enviar solicitação'));
    await t.tap(find.text('Enviar solicitação'));
    await t.pumpAndSettle();
    expect(find.text('Pedido guardado'), findsOneWidget);
    expect(find.text('A enviar'), findsOneWidget);
    final actions = await world.queue.actionsForTenant('l1-org');
    expect(actions, hasLength(1));
    expect(actions.single.payload['reason'], 'Pedido de teste');
    await t.tap(find.text('Voltar para a OS'));
    await t.pumpAndSettle();
    expect(find.text('Detalhe 1'), findsOneWidget);
  });
}
