// B-FECHA-VISTORIA-FOTOS — no app montado de verdade (roteador de produção): o
// atalho do Início abre a lista do pátio, e a tela das fotos abre pela rota.
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/yard_entry_photos_screen.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/yard_processes_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart' show loadRoboto;
import '../../support/location_gate_test_support.dart';

class _BootstrapFixo extends BootstrapNotifier {
  _BootstrapFixo(this._session);

  final BootstrapSession _session;

  @override
  Future<BootstrapSession> build() async => _session;
}

Future<ProviderContainer> _app(WidgetTester tester, Set<String> chaves) {
  final base = gateSession();
  final session = BootstrapSession(
    activeTenant: base.activeTenant,
    enabledModules: const [
      EnabledModule(id: 'patios', title: 'Pátios', route: '/yard-processes'),
    ],
    permissions: PermissionSet({
      'work_orders:read',
      'field_location:send',
      ...chaves,
    }),
    user: base.user,
  );
  final world = GateWorld(accepted: true)
    ..auth.complete(gateAuthState())
    ..bootstrap.complete(session);
  return pumpGateApp(
    tester,
    world,
    extraOverrides: [
      bootstrapNotifierProvider.overrideWith(() => _BootstrapFixo(session)),
      checklistLocalStoreProvider.overrideWithValue(
        InMemoryChecklistLocalStore(),
      ),
      yardEntryPhotoStoreProvider.overrideWithValue(
        InMemoryYardEntryPhotoStore(),
      ),
    ],
  );
}

final _atalho = find.byKey(const Key('home-vistoria-patio'));

void main() {
  setUpAll(loadRoboto);

  testWidgets('com a permissão, o atalho do Início abre a lista do pátio', (
    tester,
  ) async {
    final container = await _app(tester, {'impound:read'});
    expect(gateRoute(container), '/');
    // Sobe a lista até o atalho sair de trás da barra de abas.
    await tester.drag(find.byType(Scrollable).first, const Offset(0, -400));
    await settleGate(tester);
    await tester.tap(_atalho);
    await settleGate(tester);
    expect(gateRoute(container), '/yard-processes');
    expect(find.byType(YardProcessesScreen), findsOneWidget);
  });

  testWidgets('sem a permissão, o atalho não aparece', (tester) async {
    final container = await _app(tester, const {});
    expect(gateRoute(container), '/');
    expect(find.text('Vistoria de pátio', skipOffstage: false), findsNothing);
  });

  testWidgets('a rota das fotos da entrada abre a tela no app', (tester) async {
    final container = await _app(tester, {'impound:read'});
    await gateGo(tester, container, yardEntryPhotosLocation('p-1'));
    expect(find.byType(YardEntryPhotosScreen), findsOneWidget);
  });
}
