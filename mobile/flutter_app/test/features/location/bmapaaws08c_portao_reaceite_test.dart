// B-MAPA-AWS-08 (F8), emenda em-mapaf8b-orq-1835: o aceite acontece no PORTÃO
// de localização ("Li e aceito"), então o portão tem de mostrar o mesmo aviso
// da tela de Privacidade (a posição vai à Amazon Web Services e pode ser
// processada fora do Brasil), tirado da fonte única
// `locationConsentProcessorsText`, e dizer o motivo certo do reaceite quando a
// versão do texto muda (nunca "a organização não registrou").

import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/core/location/location_gate.dart';
import 'package:erp_techsolutions_mobile/features/location/ui/location_consent_screen.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../support/location_gate_test_support.dart';

/// O registro de quem aceitou o aviso anterior, lido pelo store de verdade.
Future<LocationConsentStatus> _acceptedOldVersion() {
  FlutterSecureStorage.setMockInitialValues({
    'erp.location.consent.v2.$gateTenant.$gateUser':
        '{"granted":true,"decided_at":"2026-11-14T03:00:00.000Z",'
        '"client_action_id":"8d5b3d1c-6c1e-4c39-9f0e-2a1f3b4c5d6e",'
        '"text_version":"2026-12.b-loc-gate.v1","server_ack":true}',
  });
  return SecureLocationConsentStore(
    const FlutterSecureStorage(),
    ownerResolver: gateOwnerResolver,
  ).status();
}

void main() {
  group('B-MAPA-AWS-08 portão de reaceite', () {
    testWidgets(
      'T-F8-GATE o portão de reaceite mostra o aviso e o motivo certo',
      (tester) async {
        final old = await tester.runAsync(_acceptedOldVersion);
        final world = GateWorld(accepted: true);
        world.store.forced = old;
        world.signIn();
        final c = await pumpGateApp(tester, world);

        expect(
          c.read(locationGateProvider).status,
          LocationGateStatus.avisoPendente,
        );
        // O aviso, da fonte única, à vista sem abrir nenhuma linha.
        expect(find.text(locationConsentProcessorsText), findsOneWidget);
        expect(find.textContaining('Amazon Web Services'), findsOneWidget);
        expect(find.textContaining('fora do Brasil'), findsOneWidget);
        // O motivo certo: o aviso mudou; a organização registrou o anterior.
        expect(
          find.text(
            'O aviso de localização mudou. Leia e aceite para continuar.',
          ),
          findsOneWidget,
        );
        expect(find.textContaining('não registrou'), findsNothing);
      },
    );

    testWidgets('T-F8-GATE primeiro aceite também mostra o aviso', (
      tester,
    ) async {
      final world = GateWorld();
      world.signIn();
      await pumpGateApp(tester, world);

      expect(find.text('Falta aceitar o aviso'), findsOneWidget);
      expect(find.text(locationConsentProcessorsText), findsOneWidget);
    });
  });
}
