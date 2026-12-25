import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../features/work_orders/domain/work_order_models.dart';

/// O resultado de tentar abrir o destino no app de navegação do aparelho.
enum NavigationLaunchResult { opened, noApp, noDestination }

/// Só o destino da navegação: a coordenada (opcional), o endereço (opcional) e
/// um rótulo fixo. Por construção, nenhum identificador da OS, do cliente ou da
/// organização chega à URL (CA-06).
class NavigationDestination {
  const NavigationDestination({
    this.latitude,
    this.longitude,
    this.endereco,
    required this.rotulo,
  });

  /// A COLETA da OS vira o destino; lê só [WorkOrder.latitude],
  /// [WorkOrder.longitude] e [WorkOrder.serviceAddress].
  factory NavigationDestination.coletaDe(WorkOrder wo) => NavigationDestination(
    latitude: wo.latitude,
    longitude: wo.longitude,
    endereco: wo.serviceAddress,
    rotulo: NavigationDestination.rotuloColeta,
  );

  /// A ENTREGA da OS (o pátio) vira o destino; lê só
  /// [WorkOrder.destinationLatitude], [WorkOrder.destinationLongitude] e
  /// [WorkOrder.destinationAddress].
  factory NavigationDestination.entregaDe(WorkOrder wo) =>
      NavigationDestination(
        latitude: wo.destinationLatitude,
        longitude: wo.destinationLongitude,
        endereco: wo.destinationAddress,
        rotulo: NavigationDestination.rotuloEntrega,
      );

  static const rotuloColeta = 'Local da coleta';
  static const rotuloEntrega = 'Local da entrega';

  final double? latitude;
  final double? longitude;
  final String? endereco;
  final String rotulo;

  bool get temDestino =>
      coordenadaValida(latitude, longitude) ||
      (endereco?.trim().isNotEmpty ?? false);
}

/// Endereço e rótulo por `Uri.encodeComponent` (espaço `%20`, vírgula `%2C`,
/// "ç" `%C3%A7`); o endereço entra com as pontas aparadas (CA-03).
String _codifica(String texto) => Uri.encodeComponent(texto);

/// Uma coordenada é válida quando as duas estão presentes, são finitas, estão
/// na faixa ([-90, 90] × [-180, 180]) e não são (0, 0).
bool coordenadaValida(double? lat, double? lng) {
  if (lat == null || lng == null) return false;
  if (!lat.isFinite || !lng.isFinite) return false;
  if (lat == 0 && lng == 0) return false;
  return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

/// As URLs que o aparelho tenta, na ordem de tentativa (CA-02/CA-03). Formato
/// fixo `toStringAsFixed(6)` (ponto decimal, independente do idioma).
List<Uri> navigationUrisFor(
  NavigationDestination d,
  TargetPlatform plataforma,
) {
  final temCoordenada = coordenadaValida(d.latitude, d.longitude);
  final lat = d.latitude?.toStringAsFixed(6);
  final lng = d.longitude?.toStringAsFixed(6);
  final rotulo = _codifica(d.rotulo);
  final endereco = (d.endereco ?? '').trim();
  final destino = temCoordenada ? '$lat,$lng' : _codifica(endereco);

  final google = Uri.parse(
    'https://www.google.com/maps/dir/?api=1&destination=$destino'
    '&travelmode=driving',
  );

  if (plataforma == TargetPlatform.iOS) {
    return [
      Uri.parse('https://maps.apple.com/?daddr=$destino&dirflg=d'),
      google,
    ];
  }

  final geo = temCoordenada
      ? Uri.parse('geo:$lat,$lng?q=$lat,$lng($rotulo)')
      : Uri.parse('geo:0,0?q=$destino');
  return [geo, google];
}

/// A abertura de destino que a UI usa; os testes injetam um fake.
abstract class NavigationLauncher {
  Future<NavigationLaunchResult> open(NavigationDestination d);
}

/// O lançador padrão do `url_launcher` (`launchUrl` com
/// `LaunchMode.externalApplication`, uma URL de cada vez na ordem; `false` ou
/// exceção passa para a próxima).
Future<bool> _launchPadrao(Uri uri, LaunchMode mode) =>
    launchUrl(uri, mode: mode);

/// A implementação real, com o lançador e a plataforma injetáveis por teste.
class UrlLauncherNavigationLauncher implements NavigationLauncher {
  UrlLauncherNavigationLauncher({
    Future<bool> Function(Uri, LaunchMode)? launcher,
    TargetPlatform? plataforma,
  }) : _launcher = launcher ?? _launchPadrao,
       _plataforma = plataforma ?? defaultTargetPlatform;

  final Future<bool> Function(Uri, LaunchMode) _launcher;
  final TargetPlatform _plataforma;

  @override
  Future<NavigationLaunchResult> open(NavigationDestination d) async {
    if (!d.temDestino) return NavigationLaunchResult.noDestination;
    final uris = navigationUrisFor(d, _plataforma);
    for (final uri in uris) {
      try {
        if (await _launcher(uri, LaunchMode.externalApplication)) {
          return NavigationLaunchResult.opened;
        }
      } catch (_) {
        // Sem app para esta URL: passa para a próxima.
      }
    }
    return NavigationLaunchResult.noApp;
  }
}

/// O lançador de verdade; os testes de tela o substituem por um fake.
final navigationLauncherProvider = Provider<NavigationLauncher>((ref) {
  return UrlLauncherNavigationLauncher();
});
