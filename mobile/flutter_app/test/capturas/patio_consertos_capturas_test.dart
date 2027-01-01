// Capturas dos avisos do pátio nos 3 temas: descarte da foto sem internet,
// câmera bloqueada e saída da conta. Não é golden: grava PNG fora do
// repositório, na pasta de `ERP_CAPTURAS_DIR`; sem a variável, é pulado.
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/pending_count_provider.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_entry_photo.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_process_models.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_arrival_photos_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_home_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/camera_blocked_notice.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../features/yard_inspection_server_fake.dart';
import 'captura_helper.dart';

class _Yard extends YardOperationBackend {
  _Yard({this.web = false});
  final bool web;
  @override
  bool get canCreateInspection => true;
  @override
  bool get onlineOnly => web;
  @override
  Future<YardArrivalPhotos> arrivalPhotos(
    String processId, {
    required bool online,
  }) async => const YardArrivalPhotos(
    requirements: [
      YardPhotoRequirement(position: 'front', label: 'Frente', required: true),
      YardPhotoRequirement(position: 'rear', label: 'Traseira', required: true),
    ],
  );
  @override
  Future<String> saveArrivalPhoto({
    required String processId,
    required String position,
    required String clientActionId,
    required EvidencePickerResult picked,
  }) async => throw StateError('sem envio');
  @override
  Future<YardOperationPage> list({
    required bool online,
    String search = '',
    int offset = 0,
  }) async => const YardOperationPage([
    YardProcessItem(
      processId: 'process',
      vehiclePlate: 'ABC1D23',
      yardName: 'Pátio Norte',
      status: 'RECEPTION',
    ),
  ]);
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

void main() {
  final skip = capturasDir == null;
  setUpAll(() async {
    if (skip) return;
    await loadRoboto();
    await loadMaterialIcons();
  });
  for (final tema in AppThemeMode.values) {
    for (final letra in [1.0, 1.3]) {
      final sufixo = '${tema.name}-${letra == 1 ? '10' : '13'}';
      Future<ProviderContainer> abrir(WidgetTester t, Widget home) async {
        fixarTela(t, const Size(390, 844));
        final chave = GlobalKey<NavigatorState>();
        final container = ProviderContainer(
          overrides: [
            yardOperationAccessProvider.overrideWithValue(
              const YardOperationAccess(enabled: true),
            ),
            yardOperationBackendProvider.overrideWithValue(_Yard()),
            pendingCountForActiveSessionProvider.overrideWith((_) async => 3),
            evidencePickerProvider.overrideWithValue(YardPickerFake()),
          ],
        );
        addTearDown(container.dispose);
        await t.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: RepaintBoundary(
              key: capturaKey,
              child: MaterialApp(
                navigatorKey: chave,
                debugShowCheckedModeBanner: false,
                theme: temaDe(tema),
                themeAnimationDuration: Duration.zero,
                builder: (context, child) => MediaQuery(
                  data: MediaQuery.of(
                    context,
                  ).copyWith(textScaler: TextScaler.linear(letra)),
                  child: CameraBlockedNotice(
                    navigatorKey: chave,
                    child: child!,
                  ),
                ),
                home: home,
              ),
            ),
          ),
        );
        await t.pumpAndSettle();
        return container;
      }

      testWidgets('foto sem internet e descarte $sufixo', skip: skip, (
        t,
      ) async {
        final container = await abrir(
          t,
          YardArrivalPhotosScreen(
            processId: 'process',
            backend: _Yard(web: true),
          ),
        );
        await t.tap(find.textContaining('Frente · obrigatória'));
        await t.pumpAndSettle();
        await t.tap(find.text('Galeria'));
        await t.pumpAndSettle();
        container.read(networkStatusProvider.notifier).setOffline();
        await t.pumpAndSettle();
        await capturar(t, '1-foto-sem-internet-$sufixo');
        await Navigator.of(
          t.element(find.byType(YardArrivalPhotosScreen)),
        ).maybePop();
        await t.pumpAndSettle();
        await capturar(t, '2-descarte-$sufixo');
      });
      testWidgets('câmera bloqueada $sufixo', skip: skip, (t) async {
        final container = await abrir(
          t,
          YardArrivalPhotosScreen(processId: 'process', backend: _Yard()),
        );
        container.read(cameraBlockedProvider.notifier).report();
        await t.pumpAndSettle();
        await capturar(t, '3-camera-bloqueada-$sufixo');
      });
      testWidgets('sair da conta $sufixo', skip: skip, (t) async {
        await abrir(
          t,
          YardOperationHomeScreen(onLogout: () {}, onOpenSync: () {}),
        );
        await t.tap(find.byType(PopupMenuButton<String>));
        await t.pumpAndSettle();
        await t.tap(find.text('Sair'));
        await t.pumpAndSettle();
        await capturar(t, '4-sair-$sufixo');
      });
    }
  }
}
