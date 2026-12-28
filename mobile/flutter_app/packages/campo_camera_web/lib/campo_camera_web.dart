import 'package:flutter_web_plugins/flutter_web_plugins.dart';

/// Impede que o registrador web carregue o scanner reservado ao app nativo.
class CampoCameraWeb {
  static void registerWith(Registrar _) {}
}
