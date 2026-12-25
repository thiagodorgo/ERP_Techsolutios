// Entrada do MARIONETTE, separada e FORA de `lib/`.
//
// O app de produção abre por `lib/main.dart`, que NÃO conhece o Marionette.
// Esta entrada é só de desenvolvimento: liga o `MarionetteBinding` pela VM de
// serviço e só existe em modo debug (o guard `kDebugMode` é eliminado pelo
// tree-shaking do AOT em perfil/release). Abra com:
//
//   flutter run -t dev/main_marionette.dart
//
// O pacote `marionette_flutter` fica em `dev_dependencies`; uma guarda de
// teste (`appvis_marionette_source_guard_test.dart`) reprova qualquer citação
// de `marionette` dentro de `lib/`.
import 'package:flutter/foundation.dart' show kDebugMode;
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:marionette_flutter/marionette_flutter.dart';

import 'package:erp_techsolutions_mobile/app/app.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';

Future<void> main() async {
  if (kDebugMode) {
    MarionetteBinding.ensureInitialized();
  } else {
    WidgetsFlutterBinding.ensureInitialized();
  }
  final db = await AppDatabase.open();
  runApp(
    ProviderScope(
      overrides: [appDatabaseProvider.overrideWithValue(db)],
      child: const ErpMobileApp(),
    ),
  );
}
