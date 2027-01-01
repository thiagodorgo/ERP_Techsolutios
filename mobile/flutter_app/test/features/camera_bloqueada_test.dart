// A câmera negada no aparelho avisa e leva às configurações, no app inteiro:
// fotos da chegada, vistoria e pedido da autoridade.
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_position_source.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_entry_photo.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_arrival_photos_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/location_gate_test_support.dart';
import 'authority/b_app_autoridade_b2_telas_support.dart';
import 'authority/b_app_autoridade_mapa_support.dart';

const _camera = MethodChannel('plugins.flutter.io/image_picker');

class _Yard extends YardOperationBackend {
  @override
  bool get canCreateInspection => true;
  @override
  bool get onlineOnly => false;
  @override
  Future<YardArrivalPhotos> arrivalPhotos(
    String processId, {
    required bool online,
  }) async => const YardArrivalPhotos(
    requirements: [
      YardPhotoRequirement(position: 'front', label: 'Frente', required: true),
    ],
  );
  @override
  Future<YardOperationPage> list({
    required bool online,
    String search = '',
    int offset = 0,
  }) async => const YardOperationPage([]);
  @override
  Future<Widget> inspection(String processId) => throw UnimplementedError();
  @override
  Future<List<YardCollectionValue>?> compare(String processId) async => null;
  @override
  Future<YardReception> reception(String processId) async =>
      const YardReception();
  @override
  Future<void> receive(String processId) => throw UnimplementedError();
}

Future<ChecklistRepository> _vistoria() async {
  final store = InMemoryChecklistLocalStore();
  final tenantId = devBootstrapSession.activeTenant.tenantId;
  await store.saveTemplate(
    MobileChecklistTemplate(
      id: 'modelo',
      tenantId: tenantId,
      title: 'Chegada',
      isRequired: true,
      schemaVersion: '1',
      status: 'active',
    ),
  );
  await store.saveSchema(
    const MobileChecklistSchema(
      id: 'schema',
      checklistId: 'modelo',
      version: '1',
      title: 'Chegada',
      fields: [
        MobileChecklistField(
          id: 'foto',
          type: MobileChecklistFieldType.photoUpload,
          label: 'Foto da frente',
          required: false,
          order: 0,
        ),
      ],
    ),
  );
  return ChecklistRepository(
    session: devBootstrapSession,
    syncQueue: InMemorySyncQueueRepository(),
    actionFactory: SyncActionFactory(
      currentUserId: () => devBootstrapSession.user.userId,
    ),
    localStore: store,
    remoteApi: PendingBackendChecklistRemoteApi(),
    blobStore: InMemoryEvidenceBlobStore(),
    allowSeedTemplates: false,
  );
}

void main() {
  final telas = <String, (Object, Finder)>{
    'fotos da chegada': (
      YardArrivalPhotosScreen(processId: 'process', backend: _Yard()),
      find.textContaining('Frente · obrigatória'),
    ),
    'vistoria': (
      '/checklists/modelo/run?workOrderId=os',
      find.text('Tirar foto'),
    ),
    'pedido da autoridade': (
      '/authority/request-removal',
      find.textContaining('foto'),
    ),
  };
  for (final entry in telas.entries) {
    testWidgets('câmera negada avisa e abre as configurações · ${entry.key}', (
      tester,
    ) async {
      var code = 'camera_access_denied';
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        _camera,
        (_) async => throw PlatformException(code: code),
      );
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          _camera,
          null,
        ),
      );
      final autoridade = entry.key == 'pedido da autoridade';
      final world = GateWorld(accepted: true);
      if (!autoridade) world.signIn();
      final repository = await _vistoria();
      final container = await pumpGateApp(
        tester,
        world,
        extraOverrides: [
          yardOperationAccessProvider.overrideWithValue(
            YardOperationAccess(enabled: entry.key != 'vistoria'),
          ),
          checklistRepositoryProvider.overrideWithValue(repository),
          if (!autoridade) ...[
            appEntryKnownProvider.overrideWithValue(true),
            appWebOnlyProvider.overrideWithValue(false),
            mobileScreenAccessProvider.overrideWithValue(
              MobileScreenAccess.fromFields(
                towAllowed: true,
                home: 'mobile.workOrders',
                screens: ['mobile.workOrders', 'mobile.towInspection'],
              ),
            ),
          ],
          if (autoridade) ...[
            authorityAuthStateProvider.overrideWith(
              () => Sessao(canUploadPhotos: true),
            ),
            authorityRepositoryProvider.overrideWithValue(ServidorMapa()),
            authorityRemovalStoreProvider.overrideWithValue(Cofre()),
            authorityPositionSourceProvider.overrideWithValue(Gps()),
          ],
        ],
      );
      if (entry.value.$1 case final String rota) {
        container.read(appRouterProvider).go(rota);
      } else {
        container
            .read(appRouterProvider)
            .routerDelegate
            .navigatorKey
            .currentState!
            .push(
              MaterialPageRoute<void>(builder: (_) => entry.value.$1 as Widget),
            );
      }
      await settleGate(tester, frames: 30);

      Future<void> camera() async {
        await tester.ensureVisible(entry.value.$2.last);
        await settleGate(tester);
        await tester.tap(entry.value.$2.last);
        await settleGate(tester, frames: 30);
        await tester.tap(find.text('Câmera'));
        await settleGate(tester, frames: 30);
      }

      await camera();
      expect(find.text('Câmera bloqueada'), findsOneWidget);
      final before = world.port.appSettingsCalls;
      await tester.tap(find.text('Abrir configurações'));
      await settleGate(tester, frames: 30);
      expect(world.port.appSettingsCalls, before + 1);
      expect(find.text('Câmera bloqueada'), findsNothing);

      // Outra falha não é recusa: não manda às configurações.
      code = 'no_available_camera';
      await camera();
      expect(find.text('Câmera bloqueada'), findsNothing);

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
      await tester.pump(const Duration(seconds: 30));
    });
  }
}
