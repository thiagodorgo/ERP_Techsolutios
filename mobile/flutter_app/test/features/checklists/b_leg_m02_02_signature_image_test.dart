import 'dart:ui' as ui;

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

  test('G1: traços no quadro maior aparecem na imagem confirmada', () async {
    final encoded = SignatureStrokes.encode([
      [const Offset(386, 220), const Offset(430, 262)],
      [const Offset(386, 220), const Offset(360, 210)],
    ]);

    final png = await SignatureImage.renderPng(encoded);
    final codec = await ui.instantiateImageCodec(png);
    try {
      final frame = await codec.getNextFrame();
      try {
        expect((frame.image.width, frame.image.height), (360, 160));
        final pixels = (await frame.image.toByteData(
          format: ui.ImageByteFormat.rawRgba,
        ))!;
        final rgba = pixels.buffer.asUint8List(
          pixels.offsetInBytes,
          pixels.lengthInBytes,
        );
        expect(rgba.any((value) => value < 255), isTrue);
      } finally {
        frame.image.dispose();
      }
    } finally {
      codec.dispose();
    }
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
