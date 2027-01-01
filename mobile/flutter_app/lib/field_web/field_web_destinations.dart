import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'field_web_access.dart';

typedef FieldWebDestination =
    Widget Function(
      Dio client,
      FieldWebAccess access,
      bool Function() isOnline,
    );

/// Pontos de junção: campoweb fornece FieldTowWebHomeScreen; patapp fornece
/// YardOperationHomeScreen com os overrides de acesso e backend HTTP.
/// Até integrar os ramos, a operação fica fechada, inclusive por URL direta.
final fieldTowWebDestinationProvider = Provider<FieldWebDestination?>(
  (_) => null,
);
final fieldYardWebDestinationProvider = Provider<FieldWebDestination?>(
  (_) => null,
);
