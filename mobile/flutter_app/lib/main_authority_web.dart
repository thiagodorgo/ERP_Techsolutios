import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'authority_web/authority_web_app.dart';
import 'features/authority_web/authority_web_scope.dart';

/// Entrada da autoridade no navegador: só as telas dela, com tudo na memória
/// da aba.
void main() => runApp(
  ProviderScope(
    overrides: authorityWebOverrides(),
    child: const AuthorityWebApp(),
  ),
);
