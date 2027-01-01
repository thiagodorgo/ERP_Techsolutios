import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'field_web_access.dart';
import 'field_web_tow_destination.dart';

typedef FieldWebDestination =
    Widget Function(
      Dio client,
      FieldWebAccess access,
      bool Function() isOnline,
    );

/// Operação de cada perfil. O guincho já está ligado; o pátio espera a
/// YardOperationHomeScreen com os overrides de acesso e backend HTTP.
/// Até integrar os ramos, a operação fica fechada, inclusive por URL direta.
final fieldTowWebDestinationProvider = Provider<FieldWebDestination?>(
  (_) =>
      (client, access, _) =>
          FieldWebTowDestination(client: client, access: access),
);
final fieldYardWebDestinationProvider = Provider<FieldWebDestination?>(
  (_) => null,
);
