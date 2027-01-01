import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test(
    'T-15 entrada web não alcança IO, Drift ou armazenamento de navegador',
    () {
      final root = Directory('lib').absolute.uri;
      final seen = <Uri>{};
      final forbidden = <String>[];
      final directives = RegExp(r'''(?:import|export)\s+'([^']+)'[^;]*;''');
      final conditional = RegExp(r"if\s*\([^)]*\)\s*'([^']+)'");

      void inspect(Uri uri) {
        if (!seen.add(uri)) return;
        final source = File.fromUri(uri).readAsStringSync();
        for (final directive in directives.allMatches(source)) {
          final imports = <String>[
            directive.group(1)!,
            for (final branch in conditional.allMatches(directive.group(0)!))
              branch.group(1)!,
          ];
          for (final specifier in imports) {
            if (specifier == 'dart:io' ||
                specifier.startsWith('package:drift/') ||
                specifier.startsWith('package:sqlite3/')) {
              forbidden.add('$uri -> $specifier');
            }
            if (!specifier.contains(':')) inspect(uri.resolve(specifier));
          }
        }
      }

      inspect(root.resolve('field_web/guincho/field_tow_web_home_screen.dart'));
      expect(seen.length, greaterThan(30));
      expect(forbidden, isEmpty);
      for (final file in Directory(
        'lib/field_web/guincho',
      ).listSync().whereType<File>()) {
        expect(file.readAsStringSync(), isNot(contains('localStorage')));
        expect(file.readAsStringSync(), isNot(contains('sessionStorage')));
        expect(file.readAsStringSync(), isNot(contains('SharedPreferences')));
      }
    },
  );
}
