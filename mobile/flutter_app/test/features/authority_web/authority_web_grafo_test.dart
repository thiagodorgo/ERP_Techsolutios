import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('o registrador da web exclui a câmera e preserva Android e iOS', () {
    final metadata =
        jsonDecode(File('.flutter-plugins-dependencies').readAsStringSync())
            as Map<String, dynamic>;
    final plugins = metadata['plugins'] as Map<String, dynamic>;

    Iterable<Object?> names(String platform) =>
        (plugins[platform] as List<dynamic>).map(
          (plugin) => (plugin as Map<String, dynamic>)['name'],
        );

    expect(names('web'), contains('campo_camera_web'));
    expect(names('web'), isNot(contains('mobile_scanner')));
    expect(names('android'), contains('mobile_scanner'));
    expect(names('ios'), contains('mobile_scanner'));
  });

  test('a web da autoridade não alcança o app de campo nem código nativo', () {
    final root = Directory('lib').absolute.uri;
    final pending = <Uri>[root.resolve('main_authority_web.dart')];
    final visited = <Uri>{};
    final violations = <String>[];
    final directives = RegExp(
      r'''\b(?:import|export|part)\s+['"]([^'"]+)['"]([^;]*);''',
      multiLine: true,
    );
    final conditionalBranch = RegExp(
      r'''if\s*\(\s*dart\.library\.(\w+)\s*\)\s*['"]([^'"]+)['"]''',
    );
    while (pending.isNotEmpty) {
      final file = pending.removeLast();
      if (!visited.add(file)) continue;
      final relative = file.toString().substring(root.toString().length);
      if (relative == 'main.dart' ||
          relative.startsWith('app/') ||
          relative == 'core/evidence/evidence_blob_store.dart') {
        violations.add(relative);
      }
      final source = File.fromUri(file);
      expect(source.existsSync(), isTrue, reason: 'Import ausente: $file');
      for (final match in directives.allMatches(source.readAsStringSync())) {
        var uri = match.group(1)!;
        for (final branch in conditionalBranch.allMatches(match.group(2)!)) {
          if (const {'js_interop', 'js', 'html'}.contains(branch.group(1))) {
            uri = branch.group(2)!;
            break;
          }
        }
        if (uri == 'dart:ffi' ||
            RegExp(
              r'(^|[/_:.-])(drift|sqlite3|geolocator|mobile_scanner)([/_:.-]|$)',
            ).hasMatch(uri)) {
          violations.add('$relative -> $uri');
        }
        const ownPackage = 'package:erp_techsolutions_mobile/';
        if (uri.startsWith(ownPackage)) {
          pending.add(root.resolve(uri.substring(ownPackage.length)));
        } else if (!uri.contains(':')) {
          pending.add(file.resolve(uri));
        }
      }
    }
    expect(violations, isEmpty, reason: violations.join('\n'));
  });
}
