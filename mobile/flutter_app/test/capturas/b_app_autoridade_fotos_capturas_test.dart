// B-APP-AUTORIDADE b2 — capturas das fotos do pedido (quem pede, a própria
// autora e o guincheiro) nos 3 temas. Não é golden: grava PNG fora do
// repositório em `ERP_CAPTURAS_DIR`; sem a variável, o teste é pulado.
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_removal.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_requests_list.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_fotos.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../features/authority/b_app_autoridade_b2_telas_support.dart';
import '../features/work_orders/b_app_autoridade_b2_campo_test.dart'
    show FotosDaOs, appDetalhe;
import 'captura_helper.dart';

/// Um desenho com cor, para a foto aparecer na captura (dados de mentira).
Future<Uint8List> _desenho(WidgetTester t, Color cor) async {
  final png = await t.runAsync(() async {
    final gravador = ui.PictureRecorder();
    final tela = Canvas(gravador);
    tela.drawRect(const Rect.fromLTWH(0, 0, 400, 300), Paint()..color = cor);
    tela.drawRRect(
      RRect.fromLTRBR(60, 110, 340, 210, const Radius.circular(24)),
      Paint()..color = Colors.white70,
    );
    for (final x in const [120.0, 280.0]) {
      tela.drawCircle(Offset(x, 214), 30, Paint()..color = Colors.black87);
    }
    final imagem = await gravador.endRecording().toImage(400, 300);
    final dados = await imagem.toByteData(format: ui.ImageByteFormat.png);
    imagem.dispose();
    return dados!.buffer.asUint8List();
  });
  return png!;
}

Future<void> _pinta(WidgetTester t) async {
  await t.pumpAndSettle();
  await t.runAsync(
    () => Future<void>.delayed(const Duration(milliseconds: 200)),
  );
  await t.pumpAndSettle();
}

Future<void> _toca(WidgetTester t, Finder alvo) async {
  await t.ensureVisible(alvo);
  await t.pumpAndSettle();
  await t.tap(alvo);
  await _pinta(t);
}

class _Servidor extends Servidor {
  _Servidor(this.imagem);
  final Uint8List imagem;

  @override
  Future<Uint8List> photoBytes(
    String token,
    String photoTargetRef,
    String photoRef,
  ) async => imagem;
}

class _FotosDaOs extends FotosDaOs {
  _FotosDaOs(this.imagem);
  final Uint8List imagem;

  @override
  Future<Uint8List> photoBytes(String workOrderId, String photoRef) async =>
      imagem;
}

ThemeData _comFonte(ThemeData base) {
  ButtonStyle fonte(ButtonStyle? s) => (s ?? const ButtonStyle()).copyWith(
    textStyle: WidgetStatePropertyAll(
      (s?.textStyle?.resolve(const {}) ?? const TextStyle()).copyWith(
        fontFamily: 'Roboto',
      ),
    ),
  );
  return base.copyWith(
    filledButtonTheme: FilledButtonThemeData(
      style: fonte(base.filledButtonTheme.style),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: fonte(base.outlinedButtonTheme.style),
    ),
    textButtonTheme: TextButtonThemeData(
      style: fonte(base.textButtonTheme.style),
    ),
    elevatedButtonTheme: ElevatedButtonThemeData(
      style: fonte(base.elevatedButtonTheme.style),
    ),
    chipTheme: base.chipTheme.copyWith(
      labelStyle: base.chipTheme.labelStyle?.copyWith(fontFamily: 'Roboto'),
    ),
  );
}

void main() {
  final skip = capturasDir == null
      ? 'sem ERP_CAPTURAS_DIR: captura só sob pedido, fora do repositório'
      : null;
  final temas = {
    'claro': ErpMobileTheme.light,
    'escuro': ErpMobileTheme.dark,
    'alto-contraste': ErpMobileTheme.highContrast,
  };

  setUpAll(() async {
    if (skip != null) return;
    await loadRoboto();
    await loadMaterialIcons();
  });

  for (final MapEntry(key: nome, value: tema) in temas.entries) {
    testWidgets('pedir-com-fotos-$nome', skip: skip != null, (t) async {
      fixarTela(t, const Size(390, 1100));
      final galeria = Galeria()
        ..proxima = await _desenho(t, const Color(0xFF3B6EA5));
      await t.pumpWidget(
        appAutoridade(
          tela: const AuthorityRequestRemovalScreen(),
          servidor: Servidor(),
          cofre: Cofre(),
          blobs: InMemoryEvidenceBlobStore(),
          galeria: galeria,
          tema: _comFonte(tema()),
        ),
      );
      await t.pumpAndSettle();
      for (var i = 0; i < 2; i++) {
        await _toca(t, find.text('Adicionar foto'));
        await _toca(t, find.text('Câmera'));
      }
      await capturar(t, 'autoridade-pedir-fotos-$nome');
    });

    testWidgets('minhas-fotos-$nome', skip: skip != null, (t) async {
      fixarTela(t, const Size(390, 700));
      final servidor = _Servidor(await _desenho(t, const Color(0xFF4F8A5B)))
        ..refs = const ['f1', 'f2']
        ..itens = [
          AuthorityRequestItem.fromServer(const {
            'client_action_id': 'acao-1',
            'photo_target_ref': fotoRef,
            'plate': 'ABC1D23',
            'requested_at': '2026-12-28T12:00:00.000Z',
            'situation': 'received',
          }),
        ];
      await t.pumpWidget(
        appAutoridade(
          tela: const Scaffold(
            body: SingleChildScrollView(
              padding: EdgeInsets.all(16),
              child: AuthorityRequestsList(),
            ),
          ),
          servidor: servidor,
          cofre: Cofre(),
          blobs: InMemoryEvidenceBlobStore(),
          tema: _comFonte(tema()),
        ),
      );
      await t.pumpAndSettle();
      await _toca(t, find.text('Ver fotos'));
      await capturar(t, 'autoridade-minhas-fotos-$nome');
      await _toca(t, find.byType(PsPhotoThumb).first);
      await capturar(t, 'autoridade-foto-aberta-$nome');
    });

    testWidgets('os-fotos-$nome', skip: skip != null, (t) async {
      fixarTela(t, const Size(390, 1100));
      final api = _FotosDaOs(await _desenho(t, const Color(0xFF8A5B4F)))
        ..refs = const ['f1', 'f2'];
      await t.pumpWidget(appDetalhe(api, tema: _comFonte(tema())));
      await t.pumpAndSettle();
      await _toca(t, find.text('Fotos da autoridade'));
      await t.ensureVisible(find.byType(PsPhotoThumb).first);
      await t.pumpAndSettle();
      await capturar(t, 'guincheiro-os-fotos-$nome');
    });
  }
}
