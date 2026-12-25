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
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../capturas/captura_helper.dart' show loadRoboto;

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: 't1', displayName: 'Pátio Sul'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read', 'expense_report:create'}),
  user: AuthenticatedUser(
    userId: 'u1',
    email: 'ana.exemplo@teste.local',
    name: 'Ana Exemplo',
    tenantRole: 'operator',
    tenantRoles: ['operator'],
    scope: 'tenant',
  ),
);
final _hoje = DateTime(2026, 12, 25, 10);
WorkOrder _os(String id, WorkOrderStatus status, SyncStatus sync) => WorkOrder(
  localId: id,
  tenantId: 't1',
  code: 'OS-$id',
  title: 'Remoção de veículo',
  customerName: 'Cliente de exemplo',
  serviceAddress: 'Rua Exemplo, 1200',
  status: status,
  priority: WorkOrderPriority.normal,
  syncStatus: sync,
  createdAt: _hoje,
  scheduledAt: _hoje,
);
Widget _app(
  ThemeData tema,
  double scale, {
  BootstrapSession session = _session,
}) {
  final router = GoRouter(
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) =>
            HomeScreen(session: session, modoDev: false, clock: () => _hoje),
      ),
    ],
  );
  return ProviderScope(
    overrides: [
      bootstrapSessionProvider.overrideWith((_) async => session),
      workOrderLocalStoreProvider.overrideWithValue(
        InMemoryWorkOrderLocalStore([
          _os('1', WorkOrderStatus.enRoute, SyncStatus.synced),
          _os('2', WorkOrderStatus.scheduled, SyncStatus.pending),
        ]),
      ),
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore()),
    ],
    child: MaterialApp.router(
      theme: tema,
      routerConfig: router,
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(
          context,
        ).copyWith(textScaler: TextScaler.linear(scale)),
        child: child!,
      ),
    ),
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadRoboto);
  const longa = BootstrapSession(
    activeTenant: TenantContext(tenantId: 't1', displayName: 'Pátio Sul'),
    enabledModules: [],
    permissions: PermissionSet({'work_orders:read'}),
    user: AuthenticatedUser(
      userId: 'u1',
      name: 'Ana Exemplo Sobrenome Comprido de Teste',
      email: 'ana.exemplo.sobrenome.comprido@dominio-de-teste.local',
      tenantRole: 'operator',
      tenantRoles: ['operator'],
      scope: 'tenant',
    ),
  );
  for (final tema in [
    ErpMobileTheme.light(),
    ErpMobileTheme.dark(),
    ErpMobileTheme.highContrast(),
  ]) {
    for (final escala in [1.3, 2.0]) {
      testWidgets('cartão comprido sem cortes: ${tema.brightness} $escala', (
        t,
      ) async {
        t.view.physicalSize = const Size(390, 844);
        t.view.devicePixelRatio = 1;
        addTearDown(t.view.resetPhysicalSize);
        addTearDown(t.view.resetDevicePixelRatio);
        await t.pumpWidget(_app(tema, escala, session: longa));
        await t.pumpAndSettle();
        expect(find.text(longa.user.name!), findsOneWidget);
        expect(find.text(longa.user.email), findsOneWidget);
        expect(find.text('Operação'), findsOneWidget);
        expect(find.text('Online'), findsOneWidget);
        _semCorte(t);
        expect(t.takeException(), isNull);
      });
    }
  }
  testWidgets('sem nome mostra e-mail, função e situação sem inventar nome', (
    t,
  ) async {
    const antiga = BootstrapSession(
      activeTenant: TenantContext(tenantId: 't1', displayName: 'Pátio Sul'),
      enabledModules: [],
      permissions: PermissionSet({'work_orders:read'}),
      user: AuthenticatedUser(
        userId: 'u1',
        email: 'pessoa@exemplo.test',
        tenantRole: 'operator',
        tenantRoles: ['operator'],
        scope: 'tenant',
      ),
    );
    await t.pumpWidget(_app(ErpMobileTheme.light(), 1, session: antiga));
    await t.pumpAndSettle();
    expect(find.text('pessoa@exemplo.test'), findsOneWidget);
    expect(find.text('Operação'), findsOneWidget);
    expect(find.text('Online'), findsOneWidget);
    expect(find.text('Ana Exemplo'), findsNothing);
    expect(
      find.descendant(
        of: find.byType(PsCard).first,
        matching: find.byIcon(Icons.person_outline),
      ),
      findsOneWidget,
    );
  });
  test('texto de situação em rota', () {
    expect(WorkOrderStatus.enRoute.label, 'A caminho');
  });
  for (final entry in {
    'claro': ErpMobileTheme.light(),
    'escuro': ErpMobileTheme.dark(),
    'contraste': ErpMobileTheme.highContrast(),
  }.entries) {
    testWidgets('início sem rolagem e botões alinhados — ${entry.key}', (
      t,
    ) async {
      t.view.physicalSize = const Size(390, 844);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      await t.pumpWidget(_app(entry.value, 1));
      await t.pumpAndSettle();
      expect(find.text('A caminho'), findsOneWidget);
      expect(find.text('—'), findsNothing);
      expect(find.textContaining('ana.exemplo'), findsOneWidget);
      expect(find.text('Ana Exemplo'), findsOneWidget);
      expect(find.text('AE'), findsOneWidget);
      expect(find.text('Online'), findsOneWidget);
      expect(find.text('Sincronizar'), findsNothing);
      final gps = find.widgetWithText(PsSecondaryButton, 'GPS');
      final continuar = find.widgetWithText(PsPrimaryButton, 'Continuar');
      expect(t.getSize(gps).height, t.getSize(continuar).height);
      final despesas = find.byKey(const Key('home-despesas'));
      expect(t.getSize(despesas).width, 358);
      final prox = find.byWidgetPredicate(
        (w) => w is MobileOsCard && w.code == 'OS-2',
      );
      expect(prox, findsOneWidget);
      final tituloProx = find.descendant(
        of: prox,
        matching: find.text('Remoção de veículo'),
      );
      expect(tituloProx, findsOneWidget);
      expect(
        t.getBottomLeft(tituloProx).dy,
        lessThan(t.getTopLeft(find.byType(MobileBottomNav)).dy),
      );
      final subtitle = find.text('Operação · Pátio Sul');
      final card = find.byType(PsCard).first;
      final respiro = t.getTopLeft(card).dy - t.getBottomLeft(subtitle).dy;
      expect(respiro, greaterThanOrEqualTo(12));
      expect(respiro, lessThanOrEqualTo(16));
      expect(t.takeException(), isNull);
    });
    for (final scale in [1.3, 2.0]) {
      testWidgets('letra ${scale * 100}% sem overflow — ${entry.key}', (
        t,
      ) async {
        t.view.physicalSize = const Size(390, 844);
        t.view.devicePixelRatio = 1;
        addTearDown(t.view.resetPhysicalSize);
        addTearDown(t.view.resetDevicePixelRatio);
        await t.pumpWidget(_app(entry.value, scale));
        await t.pumpAndSettle();
        _semCorte(t);
        expect(
          t.getSize(find.widgetWithText(PsSecondaryButton, 'GPS')).height,
          t.getSize(find.widgetWithText(PsPrimaryButton, 'Continuar')).height,
        );
        await t.drag(find.byType(ListView).first, const Offset(0, -450));
        await t.pumpAndSettle();
        _semCorte(t);
        expect(t.takeException(), isNull);
      });
    }
  }
}

void _semCorte(WidgetTester t) {
  final cortados = <String>[];
  for (final e in find.byType(RichText).evaluate()) {
    final render = e.renderObject;
    if (render is RenderParagraph && render.didExceedMaxLines) {
      cortados.add(render.text.toPlainText());
    }
  }
  expect(cortados, isEmpty, reason: 'Texto truncado');
}
