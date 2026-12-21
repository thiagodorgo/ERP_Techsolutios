// B-MAPA-AWS-08 (F8): o reaceite por versão antiga. Com a versão do aviso
// subindo de v1 para v2 (P-MAPA-2=A), um registro `granted=true` gravado com
// a versão antiga exige novo toque no próximo uso: `status().needsDecision`
// é verdadeiro e o portão não deixa enviar; depois de `acceptManualCapture()`
// (grava a versão corrente), o portão libera.

import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/core/location/location_gate.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;

const _tenant = 'bmapaaws08b';
const _oldVersionText = '2026-12.b-loc-gate.v1';

void main() {
  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
  });

  group('B-MAPA-AWS-08 reaceite por versão antiga', () {
    const owner = LocationConsentOwner(tenantId: _tenant, userId: 'operador-1');
    final store = SecureLocationConsentStore(
      const FlutterSecureStorage(),
      ownerResolver: () => owner,
    );

    test('T-M02 aceite com versão antiga exige novo toque', () async {
      // Decide com a versão corrente (grava v2 no registro do operador).
      await store.acceptManualCapture();
      expect((await store.status()).granted, isTrue);

      // Reescreve o registro como se tivesse sido aceito na versão antiga.
      await const FlutterSecureStorage().write(
        key: 'erp.location.consent.v2.$_tenant.operador-1',
        value:
            '{"granted":true,"decided_at":"2026-11-14T03:00:00.000Z",'
            '"client_action_id":"8d5b3d1c-6c1e-4c39-9f0e-2a1f3b4c5d6e",'
            '"text_version":"$_oldVersionText","server_ack":true}',
      );

      final oldStatus = await store.status();
      expect(
        oldStatus.needsDecision,
        isTrue,
        reason: 'P-MAPA-2=A: versão antiga exige novo toque',
      );
      expect(
        evaluateLocationGate(
          consent: oldStatus,
          permission: geo.LocationPermission.whileInUse,
          accuracy: geo.LocationAccuracyStatus.precise,
          serviceEnabled: true,
        ),
        LocationGateStatus.avisoPendente,
        reason: 'versão antiga não deixa enviar, mesmo com permissão em ordem',
      );

      // Novo aceite grava a versão corrente e o portão libera.
      await store.acceptManualCapture();
      final refreshed = await store.status();
      expect(
        refreshed.needsDecision,
        isFalse,
        reason: 'depois do novo toque, decide com a versão corrente',
      );
      expect(
        evaluateLocationGate(
          consent: refreshed,
          permission: geo.LocationPermission.whileInUse,
          accuracy: geo.LocationAccuracyStatus.precise,
          serviceEnabled: true,
        ),
        LocationGateStatus.aberto,
      );
    });
  });
}
