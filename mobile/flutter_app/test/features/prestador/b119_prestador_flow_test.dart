import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_prestador_local_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_stalled_resolver.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_local_store.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_repository.dart';
import 'package:erp_techsolutions_mobile/features/prestador/domain/prestador_models.dart';
import 'package:erp_techsolutions_mobile/features/prestador/ui/estoque_tecnico_screen.dart';
import 'package:erp_techsolutions_mobile/features/prestador/ui/prestador_atendimento_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

const _tenant = 'tenant-b119';
const _wo = 'wo-b119';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Tenant B119'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read', 'work_orders:status'}),
);

const _catalog = [
  TechnicianStockItem(
    sku: 'ELE-0031',
    name: 'Fusível 20A',
    category: 'Protecao',
    available: 24,
    unit: 'un',
  ),
  TechnicianStockItem(
    sku: 'CON-0009',
    name: 'Fita isolante',
    category: 'Consumivel',
    available: 8,
    unit: 'rolo',
  ),
];

PrestadorRepository _repo({
  PrestadorLocalStore? store,
  SyncActionStore? actionStore,
}) => PrestadorRepository(
  session: _session,
  syncQueue: PersistentSyncQueueRepository(
    actionStore ?? InMemorySyncActionStore([]),
  ),
  actionFactory: SyncActionFactory(),
  localStore: store ?? InMemoryPrestadorLocalStore(),
);

Widget _wrap(
  Widget child,
  PrestadorRepository repo, {
  ThemeData? theme,
  double scale = 1,
}) {
  final wo = WorkOrder(
    localId: _wo,
    serverId: 'srv-$_wo',
    tenantId: _tenant,
    code: 'OS-B119',
    title: 'Troca de disjuntor',
    customerName: 'Cliente B119',
    serviceAddress: 'Rua B119, 1',
    status: WorkOrderStatus.inService,
    priority: WorkOrderPriority.normal,
    syncStatus: SyncStatus.synced,
    createdAt: DateTime.utc(2026, 11, 14),
    serviceType: WorkOrderServiceType.provider,
  );
  final woRepo = WorkOrderRepository(
    session: _session,
    syncQueue: InMemorySyncQueueRepository(),
    actionFactory: SyncActionFactory(),
    localStore: InMemoryWorkOrderLocalStore([wo]),
    seedWorkOrders: [wo],
  );
  final router = GoRouter(
    initialLocation: '/start',
    routes: [
      GoRoute(path: '/start', builder: (_, _) => child),
      GoRoute(
        path: '/work-orders/:id/technician-stock',
        builder: (_, s) =>
            EstoqueTecnicoScreen(workOrderId: s.pathParameters['id']!),
      ),
      GoRoute(
        path: '/work-orders/:id/execute',
        builder: (_, _) => const Scaffold(body: Text('Execute')),
      ),
    ],
  );
  return ProviderScope(
    overrides: [
      bootstrapSessionProvider.overrideWith((_) async => _session),
      prestadorRepositoryProvider.overrideWithValue(repo),
      workOrderRepositoryProvider.overrideWithValue(woRepo),
    ],
    child: MaterialApp.router(
      routerConfig: router,
      theme: theme,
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
  // ── Group 1: mergeMaterials (pura) ───────────────────────────────────────
  group('B-119 mergeMaterials', () {
    test('1. adiciona novo sku', () {
      final result = mergeMaterials(
        current: const [],
        selection: {'ELE-0031': 2},
        catalog: _catalog,
        tenantId: _tenant,
        workOrderLocalId: _wo,
        idFor: (sku) => 'id-$sku',
      );
      expect(result.length, 1);
      expect(result.first.sku, 'ELE-0031');
      expect(result.first.quantity, 2);
      expect(result.first.syncStatus, SyncStatus.pending);
    });

    test('2. soma quantidade quando sku ja existe', () {
      final current = [
        WorkOrderMaterial(
          localId: 'm1',
          tenantId: _tenant,
          workOrderLocalId: _wo,
          sku: 'ELE-0031',
          name: 'Fusível 20A',
          quantity: 3,
          unit: 'un',
          syncStatus: SyncStatus.synced,
        ),
      ];
      final result = mergeMaterials(
        current: current,
        selection: {'ELE-0031': 2},
        catalog: _catalog,
        tenantId: _tenant,
        workOrderLocalId: _wo,
        idFor: (sku) => 'id-$sku',
      );
      expect(result.length, 1);
      expect(result.first.quantity, 5);
    });

    test('3. ignora quantidade zero e sku fora do catalogo', () {
      final result = mergeMaterials(
        current: const [],
        selection: {'ELE-0031': 0, 'XXX': 5},
        catalog: _catalog,
        tenantId: _tenant,
        workOrderLocalId: _wo,
        idFor: (sku) => 'id-$sku',
      );
      expect(result, isEmpty);
    });
  });

  // ── Group 2: repositorio ─────────────────────────────────────────────────
  group('B-119 PrestadorRepository', () {
    test('4. addSelection persiste materiais e enfileira sync', () async {
      final actionStore = InMemorySyncActionStore([]);
      final store = InMemoryPrestadorLocalStore();
      final repo = _repo(store: store, actionStore: actionStore);

      await repo.addSelection(
        workOrderLocalId: _wo,
        selection: {'ELE-0031': 2},
        catalog: _catalog,
      );

      final materials = await store.loadMaterials(_wo);
      expect(materials.length, 1);
      expect(materials.first.quantity, 2);

      final actions = await actionStore.load();
      final add = actions.firstWhere(
        (a) => a.type == InventorySyncActionTypes.materialAdd,
      );
      expect(add.payload['sku'], 'ELE-0031');
      expect(add.payload['quantity'], 2);
      expect(add.payload.containsKey('token'), isFalse);
    });

    test('5. materiais persistem no Drift apos recriar store', () async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);

      final material = WorkOrderMaterial(
        localId: 'mat-1',
        tenantId: _tenant,
        workOrderLocalId: _wo,
        sku: 'ELE-0031',
        name: 'Fusível 20A',
        quantity: 4,
        unit: 'un',
        syncStatus: SyncStatus.pending,
      );
      await DriftPrestadorLocalStore(db).saveMaterial(material);
      final loaded = await DriftPrestadorLocalStore(db).loadMaterials(_wo);

      expect(loaded.length, 1);
      expect(loaded.first.quantity, 4);
      expect(loaded.first.sku, 'ELE-0031');
    });

    test('6. loadTechnicianStock retorna catalogo semente', () async {
      final repo = _repo();
      final load = await repo.loadTechnicianStock();
      expect(load.items, isNotEmpty);
      expect(load.items.any((s) => s.sku == 'ELE-0031'), isTrue);
    });
  });

  // ── Group 3: EstoqueTecnicoScreen ────────────────────────────────────────
  group('B-119 EstoqueTecnicoScreen', () {
    testWidgets('7. renderiza o estoque e habilita confirmar ao selecionar', (
      t,
    ) async {
      final repo = _repo();
      await t.pumpWidget(
        _wrap(const EstoqueTecnicoScreen(workOrderId: _wo), repo),
      );
      await t.pumpAndSettle();

      expect(find.text('Disjuntor tripolar 25A'), findsOneWidget);
      final btnBefore = t.widget<FilledButton>(
        find.widgetWithText(FilledButton, 'Selecione as peças'),
      );
      expect(btnBefore.onPressed, isNull);

      await t.tap(find.text('Disjuntor tripolar 25A'));
      await t.pumpAndSettle();
      await t.tap(find.widgetWithText(OutlinedButton, 'Adicionar'));
      await t.pumpAndSettle();
      expect(find.text('Adicionar 1 peça à OS'), findsOneWidget);
    });

    testWidgets('8. o + incrementa a quantidade selecionada', (t) async {
      final repo = _repo();
      await t.pumpWidget(
        _wrap(const EstoqueTecnicoScreen(workOrderId: _wo), repo),
      );
      await t.pumpAndSettle();

      await t.tap(find.text('Disjuntor tripolar 25A'));
      await t.pumpAndSettle();
      await t.tap(find.widgetWithText(OutlinedButton, 'Adicionar'));
      await t.pumpAndSettle();
      await t.tap(find.widgetWithIcon(IconButton, Icons.add));
      await t.pumpAndSettle();

      expect(find.text('Adicionar 2 peças à OS'), findsOneWidget);
    });
  });

  // ── Group 4: PrestadorAtendimentoScreen ──────────────────────────────────
  group('B-119 PrestadorAtendimentoScreen', () {
    testWidgets('9. diagnóstico vazio ou curto mantém Avançar desabilitado', (
      t,
    ) async {
      final repo = _repo();
      await t.pumpWidget(
        _wrap(const PrestadorAtendimentoScreen(workOrderId: _wo), repo),
      );
      await t.pumpAndSettle();

      final avancar = find.widgetWithText(FilledButton, 'Ir para a execução');
      expect(t.widget<FilledButton>(avancar).onPressed, isNull);

      await t.enterText(
        find.byKey(const Key('prestador-diagnostico')),
        'curto',
      );
      await t.pumpAndSettle();
      expect(t.widget<FilledButton>(avancar).onPressed, isNull);

      await t.enterText(
        find.byKey(const Key('prestador-diagnostico')),
        '12345678',
      );
      await t.pumpAndSettle();
      expect(t.widget<FilledButton>(avancar).onPressed, isNotNull);
    });

    testWidgets(
      '10. MB-4d: execução exibe o lançamento e remover descarta na fila',
      (t) async {
        final store = InMemoryPrestadorLocalStore();
        final actionStore = InMemorySyncActionStore([]);
        await _repo(store: store, actionStore: actionStore).addSelection(
          workOrderLocalId: _wo,
          selection: {'ELE-0031': 2},
          catalog: _catalog,
        );
        final before = (await actionStore.load()).single;
        final repo = _repo(store: store, actionStore: actionStore);
        await t.pumpWidget(
          _wrap(const PrestadorAtendimentoScreen(workOrderId: _wo), repo),
        );
        await t.pumpAndSettle();

        await t.enterText(
          find.byKey(const Key('prestador-diagnostico')),
          'Equipamento com falha na fonte de alimentacao',
        );
        await t.pumpAndSettle();
        await t.tap(find.widgetWithText(FilledButton, 'Ir para a execução'));
        await t.pumpAndSettle();

        await t.dragUntilVisible(
          find.text('Fusível 20A · 2 un'),
          find.byType(ListView),
          const Offset(0, -200),
        );
        expect(find.text('ELE-0031'), findsOneWidget);
        expect(find.text('Fusível 20A · 2 un'), findsOneWidget);
        expect((await actionStore.load()).single, before);
        expect(find.text('Editar'), findsNothing);

        await t.ensureVisible(
          find.byWidgetPredicate(
            (w) =>
                w is Semantics &&
                w.properties.label == 'Tirar Fusível 20A da lista',
          ),
        );
        await t.pumpAndSettle();
        await t.tap(
          find.byWidgetPredicate(
            (w) =>
                w is Semantics &&
                w.properties.label == 'Tirar Fusível 20A da lista',
          ),
        );
        await t.pumpAndSettle();

        expect(find.text('ELE-0031'), findsNothing);
        expect(await store.loadMaterials(_wo), isEmpty);
        final discarded = (await actionStore.load()).single;
        expect(discarded.clientActionId, before.clientActionId);
        expect(discarded.type, InventorySyncActionTypes.materialAdd);
        expect(discarded.payload, before.payload);
        expect(discarded.lastErrorCode, syncDiscardedErrorCode);
      },
    );

    testWidgets('MB-4d: execução com material não estoura nos três temas', (
      t,
    ) async {
      await t.binding.setSurfaceSize(const Size(360, 800));
      addTearDown(() => t.binding.setSurfaceSize(null));
      final store = InMemoryPrestadorLocalStore([
        const WorkOrderMaterial(
          localId: 'mat-tema',
          tenantId: _tenant,
          workOrderLocalId: _wo,
          sku: 'ELE-0031',
          name: 'Fusível 20A',
          quantity: 2,
          unit: 'un',
          syncStatus: SyncStatus.failed,
        ),
      ]);
      final repo = _repo(store: store);

      for (final theme in [
        ErpMobileTheme.light(),
        ErpMobileTheme.dark(),
        ErpMobileTheme.highContrast(),
      ]) {
        for (final scale in [1.0, 1.3, 2.0]) {
          await t.pumpWidget(
            _wrap(
              const PrestadorAtendimentoScreen(workOrderId: _wo),
              repo,
              theme: theme,
              scale: scale,
            ),
          );
          await t.pumpAndSettle();
          // Com texto grande o campo do diagnóstico pode nascer abaixo da
          // dobra: a ListView só monta o que está visível.
          await t.dragUntilVisible(
            find.byKey(const Key('prestador-diagnostico')),
            find.byType(ListView),
            const Offset(0, -200),
          );
          await t.enterText(
            find.byKey(const Key('prestador-diagnostico')),
            'Diagnóstico válido',
          );
          await t.pumpAndSettle();
          await t.tap(find.widgetWithText(FilledButton, 'Ir para a execução'));
          await t.pumpAndSettle();

          await t.dragUntilVisible(
            find.text('Fusível 20A · 2 un'),
            find.byType(ListView),
            const Offset(0, -200),
          );
          expect(find.text('Fusível 20A · 2 un'), findsOneWidget);
          final fechar = find.widgetWithIcon(IconButton, Icons.close);
          expect(
            MediaQuery.textScalerOf(t.element(fechar)).scale(10),
            closeTo(10 * scale, 0.001),
          );
          final constraints = t.widget<IconButton>(fechar).constraints!;
          expect(constraints.minHeight, greaterThanOrEqualTo(48));
          expect(constraints.minWidth, greaterThanOrEqualTo(48));
          expect(find.text('Falha no envio'), findsOneWidget);
          expect(t.getSize(fechar).height, greaterThanOrEqualTo(48));
          expect(t.getSize(fechar).width, greaterThanOrEqualTo(48));
          expect(t.takeException(), isNull);
          await t.pumpWidget(const SizedBox.shrink());
          await t.pumpAndSettle();
        }
      }
    });
  });
}
