import 'dart:ui';

import 'package:erp_techsolutions_mobile/features/checklists/domain/signature_image.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/signature_strokes.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('B-LEG-M02-02: assinatura confirmada vira imagem PNG privada', () async {
    final encoded = SignatureStrokes.encode([
      [const Offset(10, 12), const Offset(80, 42)],
    ]);

    final png = await SignatureImage.renderPng(encoded);

    expect(png, isNotEmpty);
    expect(png.take(8), [137, 80, 78, 71, 13, 10, 26, 10]);
  });
}
