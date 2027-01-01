// B-LOC-GATE-APP — o arnês dos testes do portão de localização.
//
// Um lugar só para os testes de roteador antigos sobreporem o portão como
// `aberto` (§6.1 do plano), e o "mundo" dos testes do portão (b129): a sessão,
// o bootstrap, o registro do aceite, a porta de localização e as filas, todos
// falsos e controlados pelo teste. Nenhum `sleep`, `retry` ou `skip`.
import 'dart:async';

import 'package:erp_techsolutions_mobile/app/app.dart';
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/session_renewal.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/location/field_location_store.dart';
import 'package:erp_techsolutions_mobile/core/location/geolocator_device_location_provider.dart';
import 'package:erp_techsolutions_mobile/core/location/gps_service.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_api.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_providers.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_sync.dart';
import 'package:erp_techsolutions_mobile/core/location/location_gate.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_capture_service.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_local_store.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_providers.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/domain/expense_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;

/// Os testes de roteador que não são do portão sobrepõem o portão como
/// `aberto` por aqui, e só por aqui (§6.1). Nenhum teste do b129 usa isto.
List<Override> get locationGateOpenOverrides => <Override>[
  locationGateProvider.overrideWith(_OpenLocationGateNotifier.new),
];

class _OpenLocationGateNotifier extends LocationGateNotifier {
  @override
  LocationGateState build() =>
      const LocationGateState(status: LocationGateStatus.aberto, applies: true);

  @override
  Future<void> recheck() async {}
}

// ── O mundo dos testes do portão ─────────────────────────────────────────────

const gateTenant = 'tenant-b129-portao';
const gateUser = 'user-b129-portao';
const gateOrganizationName = 'Guinchos Portão B129';
const gateOwner = LocationConsentOwner(tenantId: gateTenant, userId: gateUser);

/// A versão do texto do aviso anterior (B-SAN3-17): aceite com ela não abre.
const gateOldNoticeVersion = '2026-11.b-san3-17.v1';

/// A versão do aviso novo, escrita aqui à mão (o teste não lê a constante do
/// produto para conferir o produto).
const gateNewNoticeVersion = '2026-12.b-loc-gate.v3';

LocationConsentOwner? gateOwnerResolver() => gateOwner;

BootstrapSession gateSession({bool send = true}) => BootstrapSession(
  mobileAppAllowed: true,
  screenAccess: MobileScreenAccess.fromFields(
    towAllowed: true,
    home: 'mobile.workOrders',
    screens: [
      'mobile.workOrders',
      'mobile.towExecution',
      'mobile.towInspection',
    ],
  ),
  activeTenant: const TenantContext(
    tenantId: gateTenant,
    displayName: gateOrganizationName,
  ),
  enabledModules: const [],
  permissions: PermissionSet({
    'work_orders:read',
    if (send) 'field_location:send',
  }),
  user: const AuthenticatedUser(
    userId: gateUser,
    email: 'guincheiro.portao@exemplo.com',
    tenantRole: 'field_technician',
    tenantRoles: ['field_technician'],
    scope: 'tenant',
  ),
);

AuthState gateAuthState([AuthStatus status = AuthStatus.authenticated]) =>
    AuthState(
      status: status,
      session: AuthSession(
        tokens: AuthTokens(
          accessToken: 'tok-b129',
          expiresAt: DateTime.utc(2099),
        ),
        user: const AuthUser(
          sub: gateUser,
          email: 'guincheiro.portao@exemplo.com',
          tenantId: gateTenant,
          tenantRole: 'field_technician',
          tenantRoles: ['field_technician'],
          permissions: ['field_location:send'],
          scope: 'tenant',
        ),
      ),
    );

/// A porta de localização falsa: o teste escolhe cada leitura e conta cada
/// chamada.
class FakeGatePort
    implements GeolocatorLocationPort, LocationGateGeolocatorPort {
  geo.LocationPermission permission = geo.LocationPermission.whileInUse;
  geo.LocationPermission permissionAfterRequest =
      geo.LocationPermission.whileInUse;
  geo.LocationAccuracyStatus accuracy = geo.LocationAccuracyStatus.precise;
  Object? accuracyError;
  bool serviceEnabled = true;
  final StreamController<geo.ServiceStatus> serviceStatuses =
      StreamController<geo.ServiceStatus>.broadcast(sync: true);

  int checkCalls = 0;
  int requestCalls = 0;
  int accuracyCalls = 0;
  int serviceCalls = 0;
  int appSettingsCalls = 0;
  int locationSettingsCalls = 0;

  int get readCalls => checkCalls + accuracyCalls + serviceCalls;

  @override
  Future<bool> isLocationServiceEnabled() async {
    serviceCalls++;
    return serviceEnabled;
  }

  @override
  Future<geo.LocationPermission> checkPermission() async {
    checkCalls++;
    return permission;
  }

  @override
  Future<geo.LocationPermission> requestPermission() async {
    requestCalls++;
    permission = permissionAfterRequest;
    return permission;
  }

  @override
  Future<geo.Position> getCurrentPosition({
    geo.LocationSettings? locationSettings,
  }) async => throw UnimplementedError('o portão não captura posição');

  @override
  Future<bool> openAppSettings() async {
    appSettingsCalls++;
    return true;
  }

  @override
  Stream<geo.ServiceStatus> serviceStatusStream() => serviceStatuses.stream;

  @override
  Future<geo.LocationAccuracyStatus> locationAccuracy() async {
    accuracyCalls++;
    final error = accuracyError;
    if (error != null) throw error;
    return accuracy;
  }

  @override
  Future<bool> openLocationSettings() async {
    locationSettingsCalls++;
    return true;
  }
}

/// O registro do aceite de verdade (em memória), que conta as leituras. Depois
/// de [readCap] leituras a próxima nunca responde: um laço de releitura para
/// ali, e o teste acusa pela contagem em vez de travar.
class GateConsentStore extends InMemoryLocationConsentStore {
  GateConsentStore({super.accepted}) : super(ownerResolver: gateOwnerResolver);

  static const readCap = 60;

  int statusCalls = 0;

  /// Um estado fixo no lugar do registro (ex.: o aceite do texto antigo).
  LocationConsentStatus? forced;

  /// Resposta pendente durante a conferência do portão.
  Future<LocationConsentStatus>? heldStatus;

  /// A leitura falha (R4).
  Object? failure;

  @override
  Future<LocationConsentStatus> status() {
    statusCalls++;
    if (statusCalls > readCap) return Completer<LocationConsentStatus>().future;
    final pending = heldStatus;
    if (pending != null) return pending;
    final error = failure;
    if (error != null) return Future<LocationConsentStatus>.error(error);
    final fixed = forced;
    if (fixed != null) return Future<LocationConsentStatus>.value(fixed);
    return super.status();
  }
}

/// A organização falsa do registro do aceite: grava cada decisão; sem rede,
/// lança como o cliente de verdade.
class GateConsentApi implements LocationConsentApi {
  final List<LocationConsentDecision> decisions = [];
  bool offline = false;
  int attempts = 0;

  @override
  Future<LocationConsentApiResult> grant(LocationConsentDecision decision) =>
      _send(decision);

  @override
  Future<LocationConsentApiResult> revoke(LocationConsentDecision decision) =>
      _send(decision);

  Future<LocationConsentApiResult> _send(
    LocationConsentDecision decision,
  ) async {
    attempts++;
    if (offline) throw const ApiNetworkError();
    decisions.add(decision);
    return LocationConsentApiResult(
      status: LocationConsentApiStatus.applied,
      granted: decision.granted,
    );
  }
}

/// O armazenamento de despesas que conta as leituras (T20/T21: nenhuma tela
/// protegida lê o aparelho antes de o portão liberar).
class CountingExpenseStore extends InMemoryExpenseLocalStore {
  int loads = 0;

  @override
  Future<List<ExpenseReport>> loadReports() {
    loads++;
    return super.loadReports();
  }
}

class GateTelemetrySpy implements TelemetryCaptureService {
  int starts = 0;
  int stops = 0;
  int connects = 0;
  int disconnects = 0;
  bool _capturing = false;

  @override
  bool get isCapturing => _capturing;

  @override
  void start(TenantIdResolver tenantIdResolver) {
    starts++;
    _capturing = true;
  }

  @override
  void stop() {
    stops++;
    _capturing = false;
  }

  @override
  Future<TelemetryEvent?> recordAppConnect({required String tenantId}) async {
    connects++;
    return null;
  }

  @override
  Future<TelemetryEvent?> recordAppDisconnect({
    required String tenantId,
  }) async {
    disconnects++;
    return null;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _GateOnlineNetwork extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.online;
}

/// A sessão do app sob o controle do teste: carregando até o teste completar
/// [GateWorld.auth]; com erro se o teste completar com erro.
class GateFakeAuth extends AuthNotifier {
  GateFakeAuth(this.world);

  final GateWorld world;

  void setAuthState(AuthState value) => state = AsyncValue.data(value);

  @override
  Future<AuthState> build() => world.auth.future;

  @override
  Future<void> logout() async {
    world.logouts++;
    state = const AsyncValue.data(
      AuthState(status: AuthStatus.unauthenticated),
    );
  }
}

SyncAction gateWorkAction(String id, String type) => SyncAction(
  clientActionId: id,
  tenantId: gateTenant,
  userId: gateUser,
  type: type,
  payload: const {'origem': 'b129'},
  status: SyncStatus.pending,
  createdAt: DateTime.utc(2026, 12, 4, 12),
);

/// Bootstrap de um teste que já entrou e guarda a resposta para uso offline.
class _GateCachedBootstrap implements MobileBootstrapRepository {
  _GateCachedBootstrap(this.reply) : cached = reply;

  Future<BootstrapSession?> cached;
  final Future<BootstrapSession> reply;

  @override
  Future<BootstrapSession> fetch(AuthSession? session) => reply;

  @override
  Future<BootstrapSession?> restoreCached() async => cached;

  @override
  Future<void> cache(BootstrapSession session) async {
    cached = Future.value(session);
  }

  @override
  Future<void> clearCache() async {
    cached = Future.value();
  }
}

/// O mundo de um teste do portão.
class CountingGateQueue extends InMemorySyncQueueRepository {
  int pendingReads = 0;
  int actionReads = 0;

  @override
  Future<List<SyncAction>> pendingForTenant(String tenantId) {
    pendingReads++;
    return super.pendingForTenant(tenantId);
  }

  @override
  Future<List<SyncAction>> actionsForTenant(String tenantId) {
    actionReads++;
    return super.actionsForTenant(tenantId);
  }
}

class GateWorld {
  GateWorld({
    bool accepted = false,
    this.send = true,
    this.plainPort,
    this.cacheBootstrap = false,
    ThemeModeStore? themeStore,
  }) : store = GateConsentStore(accepted: accepted),
       themeStore = themeStore ?? InMemoryThemeModeStore();

  /// A guarda do tema pessoal (B-APP-TEMAS).
  final ThemeModeStore themeStore;

  final bool send;
  final bool cacheBootstrap;

  /// Uma porta só com a interface histórica (sem leitura de precisão), no
  /// lugar de [port]: o portão tem de falhar fechado.
  final GeolocatorLocationPort? plainPort;
  final Completer<AuthState> auth = Completer<AuthState>();
  final Completer<BootstrapSession> bootstrap = Completer<BootstrapSession>();
  final GateConsentStore store;
  final FakeGatePort port = FakeGatePort();
  final GateConsentApi api = GateConsentApi();
  final InMemoryFieldLocationStore fieldStore = InMemoryFieldLocationStore();
  final InMemoryTelemetryLocalStore telemetryStore =
      InMemoryTelemetryLocalStore();
  final CountingGateQueue queue = CountingGateQueue();
  final CountingExpenseStore expenses = CountingExpenseStore();
  final GateTelemetrySpy telemetry = GateTelemetrySpy();
  int logouts = 0;

  late final LocationConsentSync sync = LocationConsentSync(
    store: store,
    currentOwner: gateOwnerResolver,
    api: () => api,
    fieldLocationStore: () => fieldStore,
    telemetryStore: () => telemetryStore,
  );

  /// Sessão conhecida e bootstrap lido.
  void signIn([AuthStatus status = AuthStatus.authenticated]) {
    auth.complete(gateAuthState(status));
    bootstrap.complete(gateSession(send: send));
  }

  List<Override> get overrides => <Override>[
    authStateProvider.overrideWith(() => GateFakeAuth(this)),
    bootstrapSessionProvider.overrideWith((ref) => bootstrap.future),
    locationConsentStoreProvider.overrideWithValue(store),
    locationConsentSyncProvider.overrideWithValue(sync),
    geolocatorLocationPortProvider.overrideWithValue(plainPort ?? port),
    syncQueueRepositoryProvider.overrideWithValue(queue),
    syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore([])),
    fieldLocationStoreProvider.overrideWithValue(fieldStore),
    telemetryLocalStoreProvider.overrideWithValue(telemetryStore),
    telemetryCaptureServiceProvider.overrideWithValue(telemetry),
    gpsAvailableProvider.overrideWith((ref) async => true),
    networkStatusProvider.overrideWith(_GateOnlineNetwork.new),
    connectivityBridgeProvider.overrideWith((ref) {}),
    workOrderLocalStoreProvider.overrideWithValue(
      InMemoryWorkOrderLocalStore(),
    ),
    expenseLocalStoreProvider.overrideWithValue(expenses),
    themeModeStoreProvider.overrideWithValue(themeStore),
    if (cacheBootstrap)
      mobileBootstrapRepositoryProvider.overrideWithValue(
        _GateCachedBootstrap(
          bootstrap.future.then(
            (session) =>
                session.withOwnerKey(sessionKeyOf(gateAuthState().session!)),
          ),
        ),
      ),
  ];
}

/// Monta o app de produção ([ErpMobileApp], com o roteador de produção) num
/// aparelho de 390 × 812 e passa pela abertura (2,2 s do splash).
/// [eachFrame] roda a cada quadro bombeado (as afirmações "em todos os
/// quadros").
Future<ProviderContainer> pumpGateApp(
  WidgetTester tester,
  GateWorld world, {
  void Function()? eachFrame,
  List<Override> extraOverrides = const [],
}) async {
  tester.view.physicalSize = const Size(1170, 2436);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final container = ProviderContainer(
    overrides: [...world.overrides, ...extraOverrides],
  );
  addTearDown(container.dispose);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: const ErpMobileApp(),
    ),
  );
  eachFrame?.call();
  for (var i = 0; i < 24; i++) {
    await tester.pump(const Duration(milliseconds: 100));
    eachFrame?.call();
  }
  await settleGate(tester, eachFrame: eachFrame);
  return container;
}

/// Bombeia quadros curtos (sem `pumpAndSettle`: a forma neutra tem um
/// indicador de progresso que não para).
Future<void> settleGate(
  WidgetTester tester, {
  int frames = 10,
  void Function()? eachFrame,
}) async {
  for (var i = 0; i < frames; i++) {
    await tester.pump(const Duration(milliseconds: 20));
    eachFrame?.call();
  }
}

String gateRoute(ProviderContainer container) => container
    .read(appRouterProvider)
    .routerDelegate
    .currentConfiguration
    .uri
    .path;

Future<void> gateGo(
  WidgetTester tester,
  ProviderContainer container,
  String location, {
  void Function()? eachFrame,
}) async {
  container.read(appRouterProvider).go(location);
  await settleGate(tester, eachFrame: eachFrame);
}

/// O sistema avisa o app de uma mudança do ciclo de vida. Vai direto ao
/// observador do app de produção ([ErpMobileApp]), o mesmo que o aparelho
/// aciona.
void gateLifecycle(WidgetTester tester, AppLifecycleState state) {
  final observer = tester.state(find.byType(ErpMobileApp));
  (observer as WidgetsBindingObserver).didChangeAppLifecycleState(state);
}

/// Volta ao app depois de ir às configurações do aparelho.
Future<void> gateResume(WidgetTester tester) async {
  gateLifecycle(tester, AppLifecycleState.inactive);
  await tester.pump();
  gateLifecycle(tester, AppLifecycleState.resumed);
  await settleGate(tester);
}
