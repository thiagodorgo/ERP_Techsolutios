import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_detail_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../support/mobile_access_test_support.dart';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const _tenant = 'tenant-b084';

const _sessionFull = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Tenant B084'),
  enabledModules: [],
  permissions: PermissionSet({
    'work_orders:read',
    'work_orders:create',
    'work_orders:status',
    'work_orders:update',
    'expense_report:read',
    'expense_report:create',
  }),
);

WorkOrder _wo({
  required String id,
  WorkOrderStatus status = WorkOrderStatus.scheduled,
  WorkOrderPriority priority = WorkOrderPriority.normal,
  DateTime? scheduledAt,
  String? title,
}) => WorkOrder(
  localId: id,
  tenantId: _tenant,
  code: 'OS-B084-$id',
  title: title ?? 'Instalacao $id',
  customerName: 'Cliente B084',
  serviceAddress: 'Rua Teste, 1',
  status: status,
  priority: priority,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 6, 12),
  scheduledAt: scheduledAt,
);

// ---------------------------------------------------------------------------
// Widget helper
// ---------------------------------------------------------------------------

Widget _wrapHome({List<WorkOrder> seed = const []}) {
  final router = GoRouter(
    initialLocation: '/',
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => HomeScreen(session: _sessionFull),
      ),
      GoRoute(
        path: '/work-orders/:id',
        builder: (_, state) =>
            WorkOrderDetailScreen(workOrderId: state.pathParameters['id']!),
      ),
    ],
  );
  return ProviderScope(
    overrides: [
      towMobileScreenOverride,
      bootstrapSessionProvider.overrideWith((_) async => _sessionFull),
      workOrderLocalStoreProvider.overrideWithValue(
        InMemoryWorkOrderLocalStore(seed),
      ),
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore([])),
    ],
    child: MaterialApp.router(routerConfig: router),
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

String _tile(WidgetTester tester, String label) => tester
    .widgetList<MobileStatTile>(find.byType(MobileStatTile))
    .firstWhere((t) => t.label == label)
    .value;

void main() {
  group('HomeScreen — blocos "Seu dia" (B-084)', () {
    testWidgets('1. os três blocos aparecem quando há OS no tenant', (
      tester,
    ) async {
      final seed = [_wo(id: 'a', status: WorkOrderStatus.scheduled)];
      await tester.pumpWidget(_wrapHome(seed: seed));
      await tester.pumpAndSettle();

      // COMUM-APP-VISUAL-2412: "Seu dia" em três números — OS hoje / Andamento / A enviar.
      expect(find.text('OS hoje'), findsOneWidget);
      expect(find.text('Andamento'), findsOneWidget);
      expect(find.text('A enviar'), findsOneWidget);
    });

    testWidgets('2. resumo sempre aparece; sem OS mostra estado vazio', (
      tester,
    ) async {
      await tester.pumpWidget(_wrapHome(seed: []));
      await tester.pumpAndSettle();

      expect(find.text('Nenhuma OS para você agora'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('OS hoje'), 200);
      expect(find.text('OS hoje'), findsOneWidget);
    });

    testWidgets('3. Andamento conta as OS em campo', (tester) async {
      final seed = [
        _wo(id: 'a', status: WorkOrderStatus.enRoute),
        _wo(id: 'b', status: WorkOrderStatus.inService),
        _wo(id: 'c', status: WorkOrderStatus.scheduled),
        _wo(id: 'd', status: WorkOrderStatus.completed),
      ];
      await tester.pumpWidget(_wrapHome(seed: seed));
      await tester.pumpAndSettle();

      expect(find.text('OS hoje'), findsOneWidget);
      expect(find.text('Andamento'), findsOneWidget);
      expect(find.text('A enviar'), findsOneWidget);
      // enRoute + inService = "em campo"; a concluída sai das abertas.
      expect(_tile(tester, 'Andamento'), '2');
    });

    // B-SAN3-13 (E1, CA-21) — o tile que contava as concluídas virou "A enviar": conta as OS com envio pendente.
    testWidgets('4. "A enviar" conta OS com envio pendente', (tester) async {
      final seed = [
        _wo(
          id: 'a',
          status: WorkOrderStatus.completed,
        ).copyWith(syncStatus: SyncStatus.pending),
        _wo(
          id: 'b',
          status: WorkOrderStatus.approved,
        ).copyWith(syncStatus: SyncStatus.pending),
        _wo(id: 'c', status: WorkOrderStatus.scheduled),
      ];
      await tester.pumpWidget(_wrapHome(seed: seed));
      await tester.pumpAndSettle();

      expect(_tile(tester, 'A enviar'), '2');
    });
  });

  group('HomeScreen — "Seu dia" e "Depois desta" (B-084)', () {
    testWidgets('5. OS agendada hoje aparece na próxima em destaque', (
      tester,
    ) async {
      final today = DateTime.now();
      final seed = [
        _wo(id: 'x', scheduledAt: today, status: WorkOrderStatus.scheduled),
      ];
      await tester.pumpWidget(_wrapHome(seed: seed));
      await tester.pumpAndSettle();

      expect(find.text('Instalacao x'), findsOneWidget);
      expect(_tile(tester, 'OS hoje'), '1');
    });

    testWidgets('6. OS de ontem (ainda aberta) também aparece', (tester) async {
      final yesterday = DateTime.now().subtract(const Duration(days: 1));
      final seed = [
        _wo(id: 'y', scheduledAt: yesterday, status: WorkOrderStatus.scheduled),
      ];
      await tester.pumpWidget(_wrapHome(seed: seed));
      await tester.pumpAndSettle();

      expect(find.text('Instalacao y'), findsOneWidget);
      expect(_tile(tester, 'OS hoje'), '0');
    });

    testWidgets('7. OS sem horário não conta em "OS hoje"', (tester) async {
      final seed = [_wo(id: 'z', status: WorkOrderStatus.scheduled)];
      await tester.pumpWidget(_wrapHome(seed: seed));
      await tester.pumpAndSettle();

      expect(find.text('Instalacao z'), findsOneWidget);
      expect(_tile(tester, 'OS hoje'), '0');
    });

    testWidgets('8. "Depois desta" mostra no máximo 5 OS', (tester) async {
      final today = DateTime.now();
      final seed = [
        for (int i = 0; i < 7; i++)
          _wo(
            id: 'wo$i',
            scheduledAt: today,
            status: WorkOrderStatus.scheduled,
            title: 'Servico $i',
          ),
      ];
      await tester.pumpWidget(_wrapHome(seed: seed));
      await tester.pumpAndSettle();

      // A próxima sai do destaque; "Depois desta" guarda até 5 (Servico 1..5).
      await tester.scrollUntilVisible(find.text('Servico 5'), 300);
      expect(find.text('Servico 5'), findsOneWidget);
      expect(find.text('Servico 6'), findsNothing);
    });

    testWidgets('9. item de "Depois desta" navega para o detalhe da OS', (
      tester,
    ) async {
      final today = DateTime.now();
      final seed = [
        _wo(id: 'nav1', scheduledAt: today, status: WorkOrderStatus.scheduled),
        _wo(id: 'nav2', scheduledAt: today, status: WorkOrderStatus.scheduled),
      ];
      await tester.pumpWidget(_wrapHome(seed: seed));
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(find.text('Instalacao nav2'), 300);
      await tester.ensureVisible(find.text('Instalacao nav2'));
      await tester.pumpAndSettle();
      await tester.tap(find.byType(MobileOsCard));
      await tester.pumpAndSettle();

      expect(find.text('OS-B084-nav2'), findsOneWidget);
      expect(find.text('Instalacao nav2'), findsOneWidget);
      expect(find.byKey(const Key('detalhe-os')), findsOneWidget);
    });
  });

  group('WorkOrderDetailScreen — label B-084', () {
    testWidgets('10. botao primario exibe "Iniciar atendimento"', (
      tester,
    ) async {
      final seed = [_wo(id: 'det1', status: WorkOrderStatus.arrived)];
      final router = GoRouter(
        initialLocation: '/',
        routes: [
          GoRoute(
            path: '/',
            builder: (_, _) => const WorkOrderDetailScreen(workOrderId: 'det1'),
          ),
        ],
      );
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            towMobileScreenOverride,
            bootstrapSessionProvider.overrideWith((_) async => _sessionFull),
            workOrderLocalStoreProvider.overrideWithValue(
              InMemoryWorkOrderLocalStore(seed),
            ),
            syncActionStoreProvider.overrideWithValue(
              InMemorySyncActionStore([]),
            ),
          ],
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      await tester.pumpAndSettle();

      // Botao fica abaixo dos cards de info — rolar para trazer ao viewport
      await tester.scrollUntilVisible(find.text('Iniciar atendimento'), 200);
      expect(find.text('Iniciar atendimento'), findsOneWidget);
    });
  });
}
