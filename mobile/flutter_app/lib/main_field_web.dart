import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'field_web/field_web_app.dart';

/// Entrada exclusiva do campo: sessão por aba, sem inicializar o app nativo.
void main() {
  WidgetsFlutterBinding.ensureInitialized();
  PaintingBinding.instance.imageCache.maximumSize = 0;
  PaintingBinding.instance.imageCache.maximumSizeBytes = 0;
  runApp(const ProviderScope(child: FieldWebApp()));
}
