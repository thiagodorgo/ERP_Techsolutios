import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/network/api_error.dart';
import '../core/network/connectivity_repository.dart';
import '../features/authority/data/authority_codec.dart';
import '../features/authority/state/authority_auth_notifier.dart';
import '../features/authority/ui/authority_layout.dart';
import '../shared/brand/patiosul_brand.dart';
import '../shared/theme/ps_cores.dart';
import '../shared/ui/mobile_kit.dart';
import '../shared/ui/ps_componentes.dart';
import 'authority_web_notice.dart';
import '../shared/theme/ps_letra.dart';

const kAuthorityWebOffline = 'Sem conexão. Para entrar, é preciso internet.';

/// O que a pessoa lê quando não deu para entrar, sem termo técnico.
String authorityWebLoginMessage(Object error) => switch (error) {
  ApiNetworkError() || ApiTimeoutError() =>
    'Não foi possível entrar agora. Confira a internet e tente de novo.',
  ApiSessionExpiredError() ||
  ApiForbiddenError() => 'Não foi possível entrar agora. Tente de novo.',
  ApiUnauthorizedError() => kAuthorityLoginRefusedMessage,
  ApiServerError(statusCode: 429) => kAuthorityRateLimitedMessage,
  ApiServerError(statusCode: 400) =>
    'Não foi possível conferir o acesso. Tente de novo.',
  _ =>
    'Não foi possível entrar agora. Tente de novo em alguns minutos ou fale '
        'com o pátio.',
};

/// Entrar, no desenho da tela de entrada do app
/// (`features/auth/login_screen.dart`), só com a credencial da autoridade.
class AuthorityWebLoginScreen extends ConsumerStatefulWidget {
  const AuthorityWebLoginScreen({super.key});

  @override
  ConsumerState<AuthorityWebLoginScreen> createState() =>
      _AuthorityWebLoginScreenState();
}

class _AuthorityWebLoginScreenState
    extends ConsumerState<AuthorityWebLoginScreen> {
  final _username = TextEditingController();
  final _password = TextEditingController();
  bool _checking = false;
  String? _error;

  @override
  void dispose() {
    _username.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _enter() async {
    if (_checking) return;
    final username = _username.text.trim();
    final password = _password.text;
    if (username.isEmpty || password.isEmpty) {
      setState(() => _error = 'Informe o usuário e a senha.');
      return;
    }
    setState(() {
      _checking = true;
      _error = null;
    });
    String? error;
    try {
      await ref
          .read(authorityAuthStateProvider.notifier)
          .login(username: username, password: password);
    } catch (failure) {
      error = authorityWebLoginMessage(failure);
    }
    // Entrou: o roteador já trocou de tela.
    if (!mounted) return;
    setState(() {
      _checking = false;
      _error = error;
    });
  }

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    final notice = ref.watch(authorityWebNoticeProvider);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 400),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (offline) ...[
                    _live(
                      const MobileNoticeBanner(
                        key: Key('entrar-sem-conexao'),
                        icon: Icons.wifi_off,
                        message: kAuthorityWebOffline,
                        tone: PillTone.warning,
                      ),
                    ),
                    const SizedBox(height: 12),
                  ],
                  _card(
                    c,
                    padding: 16,
                    child: Row(
                      children: [
                        Image.asset(
                          patiosulIconeAsset,
                          width: 44,
                          height: 44,
                          fit: BoxFit.contain,
                          excludeFromSemantics: true,
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                patiosulNome,
                                style: TextStyle(
                                  fontSize: PsLetra.corpo,
                                  fontWeight: FontWeight.w800,
                                  color: c.texto,
                                ),
                              ),
                              Text(
                                'Pedido de remoção para autoridades',
                                style: TextStyle(
                                  fontSize: PsLetra.rotulo,
                                  color: c.textoMudo,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),
                  _card(c, padding: 18, child: _form(c, offline, notice)),
                  const SizedBox(height: 16),
                  Text(
                    'O acesso vale até você sair ou fechar esta aba.',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: PsLetra.legenda,
                      color: c.textoMudo,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _form(PsCores c, bool offline, String? notice) {
    final canEnter = !_checking && !offline;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          'Entrar',
          style: TextStyle(
            fontSize: PsLetra.tituloCartao,
            fontWeight: FontWeight.w800,
            color: c.texto,
          ),
        ),
        const SizedBox(height: 14),
        if (_error case final error?) ...[
          _live(
            MobileNoticeBanner(
              key: const Key('entrar-erro'),
              icon: Icons.error_outline,
              message: error,
              tone: PillTone.danger,
            ),
          ),
          if (error == kAuthorityLoginRefusedMessage) ...[
            const SizedBox(height: 8),
            Text(
              'Guincheiros entram pelo aplicativo no celular.',
              style: TextStyle(fontSize: PsLetra.rotulo, color: c.textoMudo),
            ),
          ],
          const SizedBox(height: 14),
        ] else if (notice != null && !_checking) ...[
          _live(
            MobileNoticeBanner(
              key: const Key('entrar-aviso'),
              icon: Icons.lock_outline,
              message: notice,
              tone: PillTone.warning,
            ),
          ),
          const SizedBox(height: 14),
        ],
        TextField(
          key: const Key('entrar-usuario'),
          controller: _username,
          // O editor web usa textarea: o gerenciador de senhas do Chromium
          // pode registrar o usuario de um input mesmo com autocomplete off.
          minLines: 1,
          maxLines: 2,
          inputFormatters: [FilteringTextInputFormatter.singleLineFormatter],
          enabled: !_checking,
          autofocus: true,
          autocorrect: false,
          enableSuggestions: false,
          // Nulo: não oferece estes campos ao preenchimento do navegador.
          autofillHints: null,
          textInputAction: TextInputAction.next,
          decoration: const InputDecoration(labelText: 'Usuário'),
        ),
        const SizedBox(height: 14),
        TextField(
          key: const Key('entrar-senha'),
          controller: _password,
          enabled: !_checking,
          obscureText: true,
          autocorrect: false,
          enableSuggestions: false,
          autofillHints: null,
          textInputAction: TextInputAction.done,
          onSubmitted: canEnter ? (_) => _enter() : null,
          decoration: const InputDecoration(
            labelText: 'Senha',
            prefixIcon: Icon(Icons.lock_outline, size: 18),
          ),
        ),
        const SizedBox(height: 18),
        AuthorityKeyboardAction(
          onPressed: canEnter ? _enter : null,
          child: PsPrimaryButton(
            key: const Key('entrar-botao'),
            label: _checking ? 'Conferindo o acesso' : 'Entrar',
            onPressed: canEnter ? _enter : null,
          ),
        ),
        if (_checking) ...[
          const SizedBox(height: 10),
          const LinearProgressIndicator(minHeight: 3),
          const SizedBox(height: 8),
          _live(
            Text(
              'Pode levar alguns segundos. Não feche esta aba.',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: PsLetra.legenda, color: c.textoMudo),
            ),
          ),
        ],
      ],
    );
  }

  Widget _live(Widget child) =>
      Semantics(liveRegion: true, container: true, child: child);

  Widget _card(PsCores c, {required double padding, required Widget child}) =>
      Container(
        padding: EdgeInsets.all(padding),
        decoration: BoxDecoration(
          color: c.superficie,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: c.borda, width: c.larguraBorda),
        ),
        child: child,
      );
}
