import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'field_web/field_web_app.dart';
import 'features/authority_web/authority_web_scope.dart';

/// Porta web de guincho, autoridade e pátio, com sessões na memória da aba.
void main() {
  WidgetsFlutterBinding.ensureInitialized();
  PaintingBinding.instance.imageCache.maximumSize = 0;
  PaintingBinding.instance.imageCache.maximumSizeBytes = 0;
  runApp(
    ProviderScope(
      overrides: authorityWebOverrides(),
      child: const FieldWebApp(),
    ),
  );
}
