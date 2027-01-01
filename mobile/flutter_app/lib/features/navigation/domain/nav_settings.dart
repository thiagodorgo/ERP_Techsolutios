import 'nav_contract.dart';

/// Somente o bootstrap do servidor escolhe o par mapa/rota.
class NavSettings {
  const NavSettings.off() : mode = NavMode.off, mapStyleUrl = null;
  const NavSettings({required this.mode, this.mapStyleUrl});

  factory NavSettings.fromJson(Object? value) {
    if (value is! Map) return const NavSettings.off();
    if (value['mode'] == 'open') {
      return const NavSettings(mode: NavMode.open);
    }
    if (value['mode'] == 'aws') {
      final style = value['map_style_url'];
      final uri = style is String ? Uri.tryParse(style) : null;
      if (uri != null &&
          uri.scheme == 'https' &&
          uri.host.isNotEmpty &&
          uri.userInfo.isEmpty) {
        return NavSettings(mode: NavMode.aws, mapStyleUrl: style as String);
      }
      // Continua desligada, mas a tela distingue falta de configuração.
      return const NavSettings(mode: NavMode.aws);
    }
    return const NavSettings.off();
  }

  final NavMode mode;
  final String? mapStyleUrl;
  bool get enabled =>
      mode == NavMode.open || (mode == NavMode.aws && mapStyleUrl != null);
}
