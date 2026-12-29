import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_conflict_resolution_service.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_removal_photos_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_detail_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_removal_photos.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_fotos.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart'
    show
        GuinchoChecklistRepository,
        GuinchoRemote,
        GuinchoRemoteApi,
        capturaKey,
        fixarTela;
import '../authority/b_app_autoridade_b2_telas_support.dart' show pngBytes;

const _tenant = 'tenant-fotos';
const _user = 'user-fotos';
const _linha = Key('detalhe-os-linha-fotos-autoridade');

BootstrapSession sessaoCampo({
  String papel = 'field_technician',
  Set<String> chaves = const {'work_orders:read', 'mobile:tow:access'},
}) => BootstrapSession(
  activeTenant: const TenantContext(tenantId: _tenant, displayName: 'Org'),
  enabledModules: const [],
  permissions: PermissionSet(chaves),
  user: AuthenticatedUser(
    userId: _user,
    email: 'guincheiro@fotos.demo',
    tenantRole: papel,
    tenantRoles: [papel],
    scope: 'tenant',
  ),
);

class FotosDaOs extends WorkOrderRemovalPhotosApi {
  FotosDaOs() : super(Dio());

  List<String> refs = const ['f1'];
  PsPhotoFailure? falha;
  final pedidos = <String>[];

  @override
  Future<List<String>> photoRefs(String workOrderId) async {
    pedidos.add('lista $workOrderId');
    if (falha case final f?) throw PsPhotoError(f);
    return refs;
  }

  @override
  Future<Uint8List> photoBytes(String workOrderId, String photoRef) async {
    pedidos.add('foto $photoRef');
    if (falha case final f?) throw PsPhotoError(f);
    return pngBytes;
  }
}

Widget appDetalhe(
  FotosDaOs api, {
  BootstrapSession? sessao,
  String? serverId = 'srv-1',
  ThemeData? tema,
}) {
  final session = sessao ?? sessaoCampo();
  final wo = WorkOrder(
    localId: 'wo-1',
    serverId: serverId,
    tenantId: _tenant,
    code: 'OS-2891',
    title: 'Reboque leve',
    customerName: 'Órgão Exemplo',
    serviceAddress: 'Av. Exemplo, 100',
    status: WorkOrderStatus.enRoute,
    priority: WorkOrderPriority.high,
    syncStatus: SyncStatus.synced,
    createdAt: DateTime.utc(2026, 12, 28),
    assignedUserId: _user,
    serviceType: WorkOrderServiceType.tow,
  );
  final queue = InMemorySyncQueueRepository();
  final store = InMemoryWorkOrderLocalStore([wo]);
  final repo = WorkOrderRepository(
    session: session,
    syncQueue: queue,
    actionFactory: SyncActionFactory(),
    localStore: store,
    seedWorkOrders: [wo],
    allowSeedOrders: false,
  );
  return ProviderScope(
    overrides: [
      bootstrapSessionProvider.overrideWith((_) => Future.value(session)),
      workOrderLocalStoreProvider.overrideWithValue(store),
      syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore([])),
      workOrderRepositoryProvider.overrideWithValue(repo),
      workOrderConflictResolutionServiceProvider.overrideWithValue(
        WorkOrderConflictResolutionService(queue: queue, store: store),
      ),
      checklistRepositoryProvider.overrideWithValue(
        GuinchoChecklistRepository(
          localStore: InMemoryChecklistLocalStore(),
          remoteApi: GuinchoRemoteApi(GuinchoRemote.ok),
        ),
      ),
      workOrderRemovalPhotosApiProvider.overrideWithValue(api),
    ],
    child: RepaintBoundary(
      key: capturaKey,
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        theme: tema ?? ErpMobileTheme.light(),
        routerConfig: GoRouter(
          routes: [
            GoRoute(
              path: '/',
              builder: (_, _) =>
                  const WorkOrderDetailScreen(workOrderId: 'wo-1'),
            ),
          ],
        ),
      ),
    ),
  );
}

Future<void> _toca(WidgetTester t, Finder alvo) async {
  await t.ensureVisible(alvo);
  await t.pumpAndSettle();
  await t.tap(alvo);
  await t.pumpAndSettle();
}

void main() {
  testWidgets('T-B2-04 o guincheiro abre a foto; perdeu a OS, ela some', (
    t,
  ) async {
    fixarTela(t, const Size(390, 2000));
    final api = FotosDaOs();
    await t.pumpWidget(appDetalhe(api));
    await t.pumpAndSettle();
    expect(api.pedidos, isEmpty, reason: 'só lê quando a linha abre');

    await _toca(t, find.text('Fotos da autoridade'));
    await _toca(t, find.byType(PsPhotoThumb));
    expect(find.bySemanticsLabel('Foto aberta'), findsOneWidget);
    expect(api.pedidos, ['lista srv-1', 'foto f1', 'foto f1']);
    await _toca(t, find.text('Fechar'));

    api.falha = PsPhotoFailure.denied;
    await _toca(t, find.byType(PsPhotoThumb));
    expect(find.byType(PsPhotoThumb), findsNothing);
    expect(find.bySemanticsLabel('Foto aberta'), findsNothing);
    expect(find.textContaining('Acesso não permitido'), findsOneWidget);
  });

  testWidgets('vazio, sem internet e tentar de novo', (t) async {
    fixarTela(t, const Size(390, 2000));
    final api = FotosDaOs()..falha = PsPhotoFailure.offline;
    await t.pumpWidget(appDetalhe(api));
    await t.pumpAndSettle();
    await _toca(t, find.text('Fotos da autoridade'));
    expect(find.textContaining('Sem internet. As fotos'), findsOneWidget);
    api
      ..falha = null
      ..refs = const [];
    await _toca(t, find.text('Tentar de novo'));
    expect(
      find.text('Esta OS não tem fotos de pedido de autoridade.'),
      findsOneWidget,
    );
  });

  testWidgets(
    'sem papel, sem chave ou sem OS no servidor, a linha não existe',
    (t) async {
      fixarTela(t, const Size(390, 2000));
      for (final (sessao, serverId) in [
        (sessaoCampo(papel: 'manager'), 'srv-1'),
        (sessaoCampo(chaves: {'work_orders:read'}), 'srv-1'),
        (sessaoCampo(chaves: {'mobile:tow:access'}), 'srv-1'),
        (sessaoCampo(), null),
      ]) {
        await t.pumpWidget(const SizedBox.shrink());
        await t.pumpWidget(
          appDetalhe(FotosDaOs(), sessao: sessao, serverId: serverId),
        );
        await t.pumpAndSettle();
        expect(find.byKey(_linha), findsNothing);
      }
      expect(
        canSeeAuthorityRemovalPhotos(sessaoCampo(papel: 'technician')),
        true,
      );
    },
  );
}
