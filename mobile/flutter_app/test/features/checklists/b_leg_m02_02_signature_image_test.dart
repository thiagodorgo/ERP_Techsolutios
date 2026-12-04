import 'dart:ui';

import 'package:erp_techsolutions_mobile/features/checklists/domain/signature_image.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_signature_answer.dart';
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

  test('B-LEG-M02-02: recusa guarda nome e papel, sem anexo', () {
    const refusal = MobileChecklistSignatureAnswer(
      status: 'refused',
      role: 'responsible',
      name: 'Pessoa de Teste',
    );

    final restored = MobileChecklistSignatureAnswer.tryDecode(refusal.encode());

    expect(restored?.isRefused, isTrue);
    expect(restored?.name, 'Pessoa de Teste');
    expect(restored?.role, 'responsible');
    expect(restored?.attachmentId, isNull);
  });
}
