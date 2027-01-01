import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_upload.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_list_screen.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/data/repair_photos_repository.dart';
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
import '../support/mobile_access_test_support.dart';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: 't1', displayName: 'Pátio Sul'),
  enabledModules: [],
  permissions: PermissionSet({
    'work_orders:read',
    'work_orders:status',
    'expense_report:read',
  }),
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
  List<WorkOrder>? ordens,
  List<SyncAction> fila = const [],
  List<WorkOrderEvidence> fotos = const [],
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
  final ordensLocais = InMemoryWorkOrderLocalStore(
    ordens ??
        [
          _os('1', WorkOrderStatus.enRoute, SyncStatus.synced),
          _os('2', WorkOrderStatus.scheduled, SyncStatus.pending),
        ],
  );
  for (final foto in fotos) {
    ordensLocais.saveEvidence(foto);
  }
  return ProviderScope(
    overrides: [
      towMobileScreenOverride,
      bootstrapSessionProvider.overrideWith((_) async => session),
      workOrderLocalStoreProvider.overrideWithValue(ordensLocais),
      checklistLocalStoreProvider.overrideWithValue(
        InMemoryChecklistLocalStore(),
      ),
      currentSyncUserIdProvider.overrideWithValue('u1'),
      yardEntryPhotoStoreProvider.overrideWithValue(
        InMemoryYardEntryPhotoStore(),
      ),
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      repairPhotoStoreProvider.overrideWithValue(InMemoryRepairPhotoStore()),
      syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore(fila)),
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
        expect(find.text(longa.user.name!), findsNothing);
        expect(find.text(longa.user.email), findsNothing);
        expect(find.textContaining('Operação ·'), findsOneWidget);
        expect(find.text('Online'), findsNothing);
        _semCorte(t);
        expect(t.takeException(), isNull);
      });
    }
  }
  testWidgets('L1-01 início não repete identidade pessoal', (t) async {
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
    expect(find.text('pessoa@exemplo.test'), findsNothing);
    expect(find.textContaining('Operação ·'), findsOneWidget);
    expect(find.text('Online'), findsNothing);
    expect(find.text('Ana Exemplo'), findsNothing);
    expect(
      find.descendant(
        of: find.byType(PsCard).first,
        matching: find.byIcon(Icons.person_outline),
      ),
      findsNothing,
    );
  });
  for (final status in [WorkOrderStatus.scheduled, WorkOrderStatus.arrived]) {
    testWidgets('L1-04/05 próxima OS $status sem seção vazia', (t) async {
      await t.pumpWidget(
        _app(
          ErpMobileTheme.light(),
          1,
          ordens: [_os('1', status, SyncStatus.synced)],
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Depois desta'), findsNothing);
      expect(find.text('Em andamento'), findsNothing);
      expect(
        find.widgetWithText(
          PsPrimaryButton,
          status == WorkOrderStatus.arrived ? 'Continuar' : 'Iniciar',
        ),
        findsOneWidget,
      );
    });
  }
  testWidgets('L1-02 dois pendentes só um A enviar', (t) async {
    await t.pumpWidget(
      _app(
        ErpMobileTheme.light(),
        1,
        ordens: [
          _os('1', WorkOrderStatus.scheduled, SyncStatus.pending),
          _os('2', WorkOrderStatus.scheduled, SyncStatus.pending),
        ],
      ),
    );
    await t.pumpAndSettle();
    expect(
      find.textContaining(RegExp('a enviar', caseSensitive: false)),
      findsOneWidget,
    );
    expect(
      t
          .widget<MobileStatTile>(
            find.widgetWithText(MobileStatTile, 'A enviar'),
          )
          .value,
      '2',
    );
  });
  testWidgets('L1-04 com três OS mantém as próximas duas', (t) async {
    await t.pumpWidget(
      _app(
        ErpMobileTheme.light(),
        1,
        ordens: [
          for (final id in ['1', '2', '3'])
            _os(id, WorkOrderStatus.scheduled, SyncStatus.synced),
        ],
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('Depois desta'), findsOneWidget);
    expect(find.text('OS-2'), findsOneWidget);
    await t.scrollUntilVisible(
      find.text('OS-3'),
      150,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text('OS-3'), findsOneWidget);
  });
  final enviada = [_os('1', WorkOrderStatus.scheduled, SyncStatus.synced)];
  final pendencias = {
    'despesa na fila': (
      [
        SyncAction(
          clientActionId: 'despesa-1',
          tenantId: 't1',
          userId: 'u1',
          type: 'expense_report.create',
          payload: const {'local_id': 'despesa-local-1'},
          status: SyncStatus.pending,
          createdAt: _hoje,
        ),
      ],
      const <WorkOrderEvidence>[],
    ),
    'foto sem subir': (
      const <SyncAction>[],
      [
        WorkOrderEvidence(
          localId: 'foto-1',
          serverId: 'srv-foto-1',
          workOrderLocalId: '1',
          tenantId: 't1',
          fileName: 'foto.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 3,
          captureSource: 'camera',
          syncStatus: SyncStatus.synced,
          localBlobRef: 'blob-1',
          createdAt: _hoje,
        ),
      ],
    ),
  };
  for (final entry in pendencias.entries) {
    testWidgets('não diz Tudo enviado com ${entry.key}', (t) async {
      await t.pumpWidget(
        _app(
          ErpMobileTheme.light(),
          1,
          ordens: enviada,
          fila: entry.value.$1,
          fotos: entry.value.$2,
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Tudo enviado'), findsNothing);
      expect(find.text('A enviar'), findsOneWidget);
      expect(
        t
            .widget<MobileStatTile>(
              find.widgetWithText(MobileStatTile, 'A enviar'),
            )
            .value,
        '1',
      );
    });
  }
  testWidgets('sem pendência nenhuma diz Tudo enviado', (t) async {
    await t.pumpWidget(_app(ErpMobileTheme.light(), 1, ordens: enviada));
    await t.pumpAndSettle();
    expect(find.text('Tudo enviado'), findsOneWidget);
  });
  testWidgets('sem work_orders:status oferece abrir a OS, não continuar', (
    t,
  ) async {
    const soLeitura = BootstrapSession(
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
    await t.pumpWidget(_app(ErpMobileTheme.light(), 1, session: soLeitura));
    await t.pumpAndSettle();
    expect(find.text('Continuar'), findsNothing);
    expect(find.text('Iniciar'), findsNothing);
    expect(find.widgetWithText(PsPrimaryButton, 'Abrir OS'), findsOneWidget);
  });
  for (final grupo in ['hoje', 'a-enviar']) {
    testWidgets('trocar o chip solta o filtro que veio de grupo=$grupo', (
      t,
    ) async {
      t.view.physicalSize = const Size(390, 844);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final antiga = WorkOrder(
        localId: '9',
        tenantId: 't1',
        code: 'OS-9',
        title: 'Remoção antiga',
        customerName: 'Cliente de exemplo',
        serviceAddress: 'Rua Exemplo, 1',
        status: WorkOrderStatus.scheduled,
        priority: WorkOrderPriority.normal,
        syncStatus: SyncStatus.synced,
        createdAt: DateTime(2020),
        scheduledAt: DateTime(2020),
      );
      await t.pumpWidget(
        ProviderScope(
          overrides: [
            towMobileScreenOverride,
            bootstrapSessionProvider.overrideWith((_) async => _session),
            workOrderLocalStoreProvider.overrideWithValue(
              InMemoryWorkOrderLocalStore([antiga]),
            ),
            checklistLocalStoreProvider.overrideWithValue(
              InMemoryChecklistLocalStore(),
            ),
            syncActionStoreProvider.overrideWithValue(
              InMemorySyncActionStore(),
            ),
          ],
          child: MaterialApp.router(
            theme: ErpMobileTheme.light(),
            routerConfig: GoRouter(
              routes: [
                GoRoute(
                  path: '/',
                  builder: (_, _) => WorkOrderListScreen(grupoInicial: grupo),
                ),
              ],
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('OS-9'), findsNothing);
      await t.tap(find.text('Todas').first);
      await t.pumpAndSettle();
      expect(find.text('OS-9'), findsOneWidget);
    });
  }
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
      expect(find.textContaining('ana.exemplo'), findsNothing);
      expect(find.text('Ana Exemplo'), findsNothing);
      expect(find.text('AE'), findsNothing);
      expect(find.text('Online'), findsNothing);
      expect(find.text('Sincronizar'), findsNothing);
      final gps = find.widgetWithText(PsSecondaryButton, 'GPS');
      final continuar = find.widgetWithText(PsPrimaryButton, 'Continuar');
      expect(t.getSize(gps).height, t.getSize(continuar).height);
      final despesas = find.byKey(const Key('home-despesas'));
      expect(despesas, findsNothing);
      expect(find.text('Atalhos'), findsNothing);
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
