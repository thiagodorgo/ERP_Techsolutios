// d14mbp-2812 — capturas das telas novas do prestador (MB-4d/e) para a
// conferência visual do orquestrador. Não é golden: grava PNG fora do
// repositório, na pasta de `ERP_CAPTURAS_DIR` (E:/ERP/tmp/d14mbp-2812/capturas);
// sem a variável, o teste é pulado (o CI e a suíte não gravam nada).
import 'dart:io';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_local_store.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_repository.dart';
import 'package:erp_techsolutions_mobile/features/prestador/domain/prestador_models.dart';
import 'package:erp_techsolutions_mobile/features/prestador/ui/estoque_tecnico_screen.dart';
import 'package:erp_techsolutions_mobile/features/prestador/ui/materiais_usados_screen.dart';
import 'package:erp_techsolutions_mobile/features/prestador/ui/prestador_atendimento_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'captura_helper.dart';

const _tenant = 'tenant-d14cap';
const _wo = 'wo-d14cap';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Pátio Sul'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read'}),
);

WorkOrder _woDe() => WorkOrder(
  localId: _wo,
  serverId: 'srv-$_wo',
  tenantId: _tenant,
  code: 'OS-2812',
  title: 'Troca de disjuntor',
  customerName: 'Mariana Costa',
  serviceAddress: 'Av. das Palmeiras, 470 — Centro',
  status: WorkOrderStatus.inService,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 12, 29),
  serviceType: WorkOrderServiceType.provider,
  vehiclePlate: 'PTS-2C41',
  attendedVehicleModel: 'Gol 1.6',
);

WorkOrderRepository _woRepo() {
  final wo = _woDe();
  return WorkOrderRepository(
    session: _session,
    syncQueue: InMemorySyncQueueRepository(),
    actionFactory: SyncActionFactory(),
    localStore: InMemoryWorkOrderLocalStore([wo]),
    seedWorkOrders: [wo],
  );
}

WorkOrderMaterial _material() => const WorkOrderMaterial(
  localId: 'mat-cap',
  tenantId: _tenant,
  workOrderLocalId: _wo,
  sku: 'ELE-0031',
  name: 'Fusível 20A',
  quantity: 2,
  unit: 'un',
  syncStatus: SyncStatus.synced,
);

PrestadorRepository _repo({List<WorkOrderMaterial> materiais = const []}) =>
    PrestadorRepository(
      session: _session,
      syncQueue: PersistentSyncQueueRepository(InMemorySyncActionStore([])),
      actionFactory: SyncActionFactory(),
      localStore: InMemoryPrestadorLocalStore(materiais),
    );

Widget _app(Widget child, PrestadorRepository repo) => ProviderScope(
  overrides: [
    bootstrapSessionProvider.overrideWith((_) async => _session),
    prestadorRepositoryProvider.overrideWithValue(repo),
    workOrderRepositoryProvider.overrideWithValue(_woRepo()),
  ],
  child: RepaintBoundary(
    key: capturaKey,
    child: MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: _comFonte(ErpMobileTheme.light()),
      themeAnimationDuration: Duration.zero,
      home: child,
    ),
  ),
);

/// A Roboto do repositório nos botões e nos chips, como o
/// `bmarca_capturas_test` faz: o tema do app não crava `fontFamily` ali, e sem
/// isso o texto sai em tarjas na captura.
ThemeData _comFonte(ThemeData base) {
  ButtonStyle fonte(ButtonStyle? s) => (s ?? const ButtonStyle()).copyWith(
    textStyle: WidgetStatePropertyAll(
      (s?.textStyle?.resolve(const {}) ?? const TextStyle()).copyWith(
        fontFamily: 'Roboto',
      ),
    ),
  );
  return base.copyWith(
    filledButtonTheme: FilledButtonThemeData(
      style: fonte(base.filledButtonTheme.style),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: fonte(base.outlinedButtonTheme.style),
    ),
    textButtonTheme: TextButtonThemeData(
      style: fonte(base.textButtonTheme.style),
    ),
    elevatedButtonTheme: ElevatedButtonThemeData(
      style: fonte(base.elevatedButtonTheme.style),
    ),
    chipTheme: base.chipTheme.copyWith(
      labelStyle: base.chipTheme.labelStyle?.copyWith(fontFamily: 'Roboto'),
    ),
  );
}

void main() {
  final skip = capturasDir == null
      ? 'sem ERP_CAPTURAS_DIR: captura só sob pedido, fora do repositório'
      : null;

  setUpAll(() async {
    if (skip != null) return;
    await loadRoboto();
    await loadMaterialIcons();
    // O código da peça sai em `monospace`, que o teste não tem.
    await (FontLoader('monospace')..addFont(
          File(
            'test/assets/fonts/roboto/roboto-regular.ttf',
          ).readAsBytes().then(ByteData.sublistView),
        ))
        .load();
  });

  testWidgets('diagnóstico do prestador (MB-4e)', skip: skip != null, (
    t,
  ) async {
    fixarTela(t, const Size(360, 800));
    final repo = _repo();
    await t.pumpWidget(
      _app(const PrestadorAtendimentoScreen(workOrderId: _wo), repo),
    );
    await t.pumpAndSettle();
    await capturar(t, 'd14mbp-diagnostico-360x800', pixelRatio: 1);
  });

  testWidgets(
    'execução do prestador com material lançado (MB-4e)',
    skip: skip != null,
    (t) async {
      fixarTela(t, const Size(360, 800));
      final repo = _repo(materiais: [_material()]);
      await t.pumpWidget(
        _app(const PrestadorAtendimentoScreen(workOrderId: _wo), repo),
      );
      await t.pumpAndSettle();
      await t.enterText(
        find.byKey(const Key('prestador-diagnostico')),
        'Disjuntor principal com folga e aquecimento no borne de entrada.',
      );
      await t.pumpAndSettle();
      await t.tap(find.widgetWithText(FilledButton, 'Avançar'));
      await t.pumpAndSettle();
      await capturar(t, 'd14mbp-execucao-360x800', pixelRatio: 1);
    },
  );

  testWidgets('materiais usados (MB-4d)', skip: skip != null, (t) async {
    fixarTela(t, const Size(360, 800));
    final repo = _repo(materiais: [_material()]);
    await t.pumpWidget(
      _app(const MateriaisUsadosScreen(workOrderId: _wo), repo),
    );
    await t.pumpAndSettle();
    await capturar(t, 'd14mbp-materiais-360x800', pixelRatio: 1);
  });

  testWidgets('estoque do técnico (MB-4e)', skip: skip != null, (t) async {
    fixarTela(t, const Size(360, 800));
    await t.pumpWidget(
      _app(const EstoqueTecnicoScreen(workOrderId: _wo), _repo()),
    );
    await t.pumpAndSettle();
    await capturar(t, 'd14mbp-estoque-360x800', pixelRatio: 1);
  });

  testWidgets('estoque do técnico com o detalhe aberto', skip: skip != null, (
    t,
  ) async {
    fixarTela(t, const Size(360, 800));
    await t.pumpWidget(
      _app(const EstoqueTecnicoScreen(workOrderId: _wo), _repo()),
    );
    await t.pumpAndSettle();
    await t.tap(find.text('Disjuntor tripolar 25A'));
    await t.pumpAndSettle();
    await capturar(t, 'd14mbp-estoque-detalhe-360x800', pixelRatio: 1);
  });
}
