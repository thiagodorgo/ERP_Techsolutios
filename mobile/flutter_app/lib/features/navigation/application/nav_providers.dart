import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_tts/flutter_tts.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/auth/session_http_client.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/location/geolocator_device_location_provider.dart';
import '../../../core/sync/sync_providers.dart'
    show locationConsentStoreProvider;
import '../../work_orders/domain/work_order_models.dart';
import '../data/nav_fix_source.dart';
import '../data/nav_route_source.dart';
import '../data/nav_screen_awake.dart';
import '../data/nav_voice.dart';
import '../domain/nav_contract.dart';
import '../domain/nav_engine.dart';
import '../domain/nav_settings.dart';

final navAndroidProvider = Provider<bool>(
  (ref) => !kIsWeb && defaultTargetPlatform == TargetPlatform.android,
);
// O bootstrap histórico pode vir do disco e não conter a configuração nova.
// Pergunta uma vez por sessão; não guarda URL de mapa/chave no cache local.
// A conectividade não invalida esta resposta: uma viagem já iniciada segue offline.
final navLiveSettingsProvider = FutureProvider<NavSettings>((ref) async {
  final key = ref.watch(sessionKeyProvider);
  final session = ref.read(authStateProvider).asData?.value.session;
  if (key == null || session == null) return const NavSettings.off();
  try {
    final bootstrap = await ref
        .watch(mobileBootstrapRepositoryProvider)
        .fetch(session);
    if (!bootstrapBelongsTo(bootstrap, session)) return const NavSettings.off();
    return bootstrap.navigation;
  } catch (_) {
    return const NavSettings.off();
  }
});
final navSettingsProvider = Provider<NavSettings>(
  (ref) =>
      ref.watch(navLiveSettingsProvider).asData?.value ??
      const NavSettings.off(),
);

/// A mesma condição da porta da tela. A atribuição é reconferida pelo servidor.
bool canNavigate(
  WorkOrder order,
  BootstrapSession session, {
  required bool android,
  NavSettings? settings,
}) =>
    android &&
    (settings ?? session.navigation).enabled &&
    session.screenAccess.allows(MobileScreen.towExecution) &&
    session.permissions.permissions.contains('mobile:tow:access') &&
    session.permissions.permissions.contains('work_orders:update') &&
    order.serviceType == WorkOrderServiceType.tow &&
    order.tenantId == session.activeTenant.tenantId &&
    order.serverId != null &&
    order.assignedUserId == session.user.userId;

final navRouteSourceProvider = Provider<NavRouteSource>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  return HttpNavRouteSource(sessionHttpClient(ref, config));
});
final navEngineProvider = Provider<NavEngine Function()>(
  (ref) => createNavEngine,
);

// Implementações da frente navvoz; as assinaturas foram medidas no ramo dela.
final navVoiceProvider = Provider<NavVoice Function(void Function(String))>(
  (ref) =>
      (warning) => QueuedNavVoice(
        port: FlutterNavSpeechPort(FlutterTts()),
        store: const SecureNavMuteStore(FlutterSecureStorage()),
        onWarning: warning,
      ),
);
final navScreenAwakeProvider = Provider<NavScreenAwake>(
  (ref) => const WakelockNavScreenAwake(),
);
final navFixSourceProvider = Provider<NavFixSource>(
  (ref) => GeolocatorNavFixSource(
    port: const NativeGeolocatorLocationPort(),
    consentStore: ref.watch(locationConsentStoreProvider),
  ),
);
