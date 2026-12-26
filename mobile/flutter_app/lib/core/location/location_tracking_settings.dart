import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart' as geo;

import 'location_notice_texts.dart';

/// Intervalo entre posições pedido ao Android: a mesma cadência da captura.
const locationTrackingInterval = Duration(seconds: 60);

/// Como cada plataforma mantém a posição chegando com o app minimizado.
///
/// Android: serviço em primeiro plano com aviso fixo (sem a permissão de
/// localização em segundo plano; o serviço nasce com o app aberto). Sem
/// `wakeLock`: exigiria outra permissão.
///
/// iPhone: `UIBackgroundModes: location` no Info.plist, atualizações em segundo
/// plano e o indicador visível do sistema, com a permissão "durante o uso".
geo.LocationSettings locationTrackingSettings(TargetPlatform platform) {
  return switch (platform) {
    TargetPlatform.android => geo.AndroidSettings(
      accuracy: geo.LocationAccuracy.high,
      distanceFilter: 0,
      intervalDuration: locationTrackingInterval,
      foregroundNotificationConfig: const geo.ForegroundNotificationConfig(
        notificationTitle: locationTrackingNotificationTitle,
        notificationText: locationTrackingNotificationText,
        notificationChannelName: locationTrackingChannelName,
        setOngoing: true,
      ),
    ),
    TargetPlatform.iOS => geo.AppleSettings(
      accuracy: geo.LocationAccuracy.high,
      distanceFilter: 0,
      pauseLocationUpdatesAutomatically: false,
      allowBackgroundLocationUpdates: true,
      showBackgroundLocationIndicator: true,
    ),
    _ => const geo.LocationSettings(accuracy: geo.LocationAccuracy.high),
  };
}
