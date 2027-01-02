// O app fechado não grava a própria saída: a abertura seguinte registra, na
// última hora em que ele estava vivo.
import 'package:erp_techsolutions_mobile/core/location/device_location_provider.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/open_access_mark.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_capture_service.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_local_store.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_signal_source.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

class _NoConsent implements LocationConsentStore {
  @override
  Future<bool> hasAcceptedManualCapture() async => false;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _NoDevice implements DeviceLocationProvider {
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final opened = DateTime.utc(2027, 1, 2, 17, 25);
  late InMemoryTelemetryLocalStore store;
  late DateTime now;
  late String user;

  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    store = InMemoryTelemetryLocalStore();
    now = opened;
    user = 'pessoa-a';
  });

  TelemetryCaptureService service(OpenAccessMark mark) =>
      TelemetryCaptureService(
        store: store,
        deviceLocationProvider: _NoDevice(),
        consentStore: _NoConsent(),
        signalSource: const FixedTelemetrySignalSource(null),
        currentUserId: () => user,
        hasLocationSendPermission: () => true,
        clock: () => now,
        openAccessMark: mark,
      );

  Future<List<(TelemetryEventType, String?, DateTime)>> log() async => [
    for (final e in await store.eventsForTenant('org'))
      (e.eventType, e.userId, e.capturedAt),
  ];

  testWidgets('app encerrado: a abertura seguinte grava a saída na última hora '
      'viva, da pessoa que estava', (tester) async {
    final first = service(OpenAccessMark())..start(() => 'org');
    await first.recordAppConnect(tenantId: 'org');
    now = opened.add(const Duration(minutes: 4));
    await tester.pump(const Duration(minutes: 1));
    first.stop(); // o processo acaba aqui, sem gravar a saída

    user = 'pessoa-b';
    now = opened.add(const Duration(hours: 2));
    await service(OpenAccessMark()).recordAppConnect(tenantId: 'org');

    expect(await log(), [
      (TelemetryEventType.appConnect, 'pessoa-a', opened),
      (
        TelemetryEventType.appDisconnect,
        'pessoa-a',
        opened.add(const Duration(minutes: 4)),
      ),
      (
        TelemetryEventType.appConnect,
        'pessoa-b',
        opened.add(const Duration(hours: 2)),
      ),
    ]);
  });

  test('saída já gravada não se repete na abertura seguinte', () async {
    final first = service(OpenAccessMark());
    await first.recordAppConnect(tenantId: 'org');
    await first.recordAppDisconnect(tenantId: 'org');
    now = opened.add(const Duration(hours: 1));
    await service(OpenAccessMark()).recordAppConnect(tenantId: 'org');
    expect((await log()).map((e) => e.$1), [
      TelemetryEventType.appConnect,
      TelemetryEventType.appDisconnect,
      TelemetryEventType.appConnect,
    ]);
  });

  test('serviço refeito na mesma execução não inventa saída', () async {
    final mark = OpenAccessMark();
    await service(mark).recordAppConnect(tenantId: 'org');
    await service(mark).recordAppConnect(tenantId: 'org');
    expect(
      (await log()).map((e) => e.$1),
      isNot(contains(TelemetryEventType.appDisconnect)),
    );
  });
}
