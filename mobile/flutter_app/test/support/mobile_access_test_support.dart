import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';

import 'package:flutter_riverpod/misc.dart' show Override;

/// O que o servidor responde a quem trabalha no guincho: as três telas do app.
/// Sem essa resposta o app fica fechado (B-TELAS-PERMISSAO-POR-USUARIO), então
/// o teste que abre uma tela do guincho declara o acesso aqui.
final towMobileScreenAccess = MobileScreenAccess.fromFields(
  towAllowed: true,
  home: 'mobile.workOrders',
  screens: [for (final screen in MobileScreen.values) screen.id],
);

/// Para o teste que monta a tela sem passar pela pergunta ao servidor.
final Override towMobileScreenOverride = mobileScreenAccessProvider
    .overrideWithValue(towMobileScreenAccess);
