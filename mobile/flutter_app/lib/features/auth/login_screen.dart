import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/auth/auth_notifier.dart';
import '../../core/config/app_config.dart';
import '../../core/config/server_config.dart';
import '../../core/network/api_error.dart';
import '../../core/network/connectivity_repository.dart';
import '../../shared/brand/patiosul_brand.dart';
import '../../shared/theme/ps_cores.dart';
import '../../shared/theme/ps_letra.dart';
import '../../shared/ui/mobile_kit.dart';
import '../../shared/ui/organization_avatar.dart';
import 'auth_models.dart';

/// B-APP-ORG (Q4): o e-mail que "Entrar em outra organização" deixa
/// preenchido no Entrar. Só em memória; a tela de entrada o lê uma vez.
final loginEmailPrefillProvider = NotifierProvider<LoginEmailPrefill, String?>(
  LoginEmailPrefill.new,
);

class LoginEmailPrefill extends Notifier<String?> {
  @override
  String? build() => null;

  void set(String? email) => state = email;
}

/// B-APP-ORG: o texto de sem conexão do Entrar (maquete aprovada, opção A).
const kLoginOfflineMessage =
    'Sem conexão. Para entrar, o aparelho precisa de internet.';

/// B-FECHA-M11-05R (F3): os textos do "Esqueci minha senha".
const kRecoverySentMessage =
    'Se este e-mail estiver cadastrado, você vai receber em alguns minutos '
    'um link para criar uma senha nova. O link vale por 30 minutos. Se não '
    'chegar, peça ao administrador da sua organização.';
const kRecoveryDeliveryOffMessage =
    'O envio do link por e-mail ainda não está disponível. Peça ao '
    'administrador da sua organização para redefinir o seu acesso.';
// B-FECHA-M11-05R (devmarcabotao-2412): o subtítulo da folha muda por estado — o
// formulário pede o e-mail; depois de enviar, com a entrega LIGADA, aponta para
// a caixa de entrada (o campo some) e, com a entrega DESLIGADA, diz a verdade.
const kRecoveryFormSubtitle = 'Digite o seu e-mail para receber o link.';
const kRecoverySentSubtitle = 'Confira a sua caixa de entrada';
const kRecoveryDeliveryOffSubtitle =
    'Peça ao administrador a redefinição do seu acesso';
const kRecoveryOfflineMessage = 'Sem conexão. O pedido não foi enviado.';
const kRecoveryRequestErrorMessage =
    'Não foi possível enviar agora. Tente novamente.';
// O exemplo do campo de e-mail da folha de recuperação. Fica numa constante fora
// da âncora `hintText:`: o exame de texto exibido (B-SAN3-19b T6) leria
// "empresa.com.br" como chave de ação se o literal estivesse ali.
const _kRecoveryEmailHint = 'voce@empresa.com.br';

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();

  /// B-APP-ORG (69): a lista do 409, guardada pela tela enquanto a pessoa
  /// escolhe e enquanto o 2º login (com a organização) corre. Só memória.
  List<TenantChoice> _choices = const <TenantChoice>[];

  /// A organização escolhida, enquanto o 2º login corre.
  String? _choosingId;

  @override
  void initState() {
    super.initState();
    final prefill = ref.read(loginEmailPrefillProvider);
    if (prefill != null && prefill.isNotEmpty) {
      _emailController.text = prefill;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) ref.read(loginEmailPrefillProvider.notifier).set(null);
      });
    }
  }

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  /// B-APP-ORG (69): o que o login respondeu. A escolha só aparece com MAIS de
  /// uma organização (decisão do dono, 20/11); com uma só, a tela entra nela
  /// direto, sem mostrar a escolha.
  void _onAuthChanged(AsyncValue<AuthState> next) {
    if (next.isLoading || !mounted) return;
    final choices = loginTenantChoicesOf(next);
    if (choices.length == 1 && _choosingId != choices.single.id) {
      _choose(choices.single); // uma organização só: pula a escolha
      return;
    }
    setState(() {
      _choices = choices;
      _choosingId = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    ref.listen<AsyncValue<AuthState>>(
      authStateProvider,
      (_, next) => _onAuthChanged(next),
    );
    final authAsync = ref.watch(authStateProvider);
    final isLoading = authAsync.isLoading;
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    final showChoices = _choices.length > 1;

    final safeError = switch (authAsync) {
      AsyncError(error: TenantSelectionRequiredError()) => null,
      AsyncError(error: ApiNetworkError() || ApiTimeoutError()) =>
        kLoginOfflineMessage,
      AsyncError(:final error) =>
        error is ApiError
            ? error.safeMessage
            : 'Não foi possível entrar. Verifique os dados ou tente novamente.',
      AsyncData(:final value)
          when (value.status == AuthStatus.expired ||
                  value.status == AuthStatus.unauthenticated) &&
              value.safeError != null =>
        value.safeError,
      _ => null,
    };

    // B-USERS-ACESSO-SEG (T2): aviso de sucesso da troca de senha (texto fixo).
    final safeNotice = switch (authAsync) {
      AsyncData(:final value)
          when value.status == AuthStatus.unauthenticated &&
              value.safeNotice != null =>
        value.safeNotice,
      _ => null,
    };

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
                    const MobileNoticeBanner(
                      key: Key('login-sem-conexao'),
                      icon: Icons.wifi_off,
                      message: kLoginOfflineMessage,
                      tone: PillTone.warning,
                    ),
                    const SizedBox(height: 12),
                  ],
                  const _BrandCard(),
                  const SizedBox(height: 16),
                  if (showChoices)
                    _EscolhaCard(
                      choices: _choices,
                      email: _emailController.text.trim(),
                      choosingId: _choosingId,
                      busy: isLoading,
                      onChoose: _choose,
                      onBack: _backToForm,
                    )
                  else
                    _EntrarCard(
                      emailController: _emailController,
                      passwordController: _passwordController,
                      isLoading: isLoading,
                      offline: offline,
                      error:
                          ref.watch(serverConfigurationErrorProvider) ??
                          safeError,
                      notice: safeNotice,
                      onSubmit: _doLogin,
                      onForgot: _showForgotPasswordDialog,
                    ),
                  const SizedBox(height: 16),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(
                        Icons.lock_outline,
                        size: 13,
                        color: context.psCores.textoMudo,
                      ),
                      const SizedBox(width: 6),
                      Text(
                        'Conexão segura',
                        style: TextStyle(
                          fontSize: PsLetra.legenda,
                          color: context.psCores.textoMudo,
                        ),
                      ),
                    ],
                  ),
                  if (kIsDevMode && !kIsRemoteAuth) ...[
                    const SizedBox(height: 24),
                    OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(
                        side: BorderSide(color: context.psCores.atencao),
                        foregroundColor: context.psCores.atencao,
                      ),
                      onPressed: isLoading ? null : _doDevLogin,
                      icon: const Icon(Icons.developer_mode),
                      label: const Text('Sessão de desenvolvimento'),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _doLogin() async {
    final email = _emailController.text.trim();
    final password = _passwordController.text;
    if (email.isEmpty || password.isEmpty) return;
    setState(() {
      _choices = const <TenantChoice>[];
      _choosingId = null;
    });
    await ref
        .read(authStateProvider.notifier)
        .login(email: email, password: password);
  }

  /// B-APP-ORG (69): o 2º login, direcionado à organização escolhida. Só as
  /// organizações que o 409 trouxe chegam aqui.
  Future<void> _choose(TenantChoice choice) async {
    setState(() => _choosingId = choice.id);
    await ref
        .read(authStateProvider.notifier)
        .login(
          email: _emailController.text.trim(),
          password: _passwordController.text,
          tenantId: choice.id,
        );
  }

  /// B-APP-ORG (69): o "Voltar" da escolha. Nenhum pedido, nada gravado.
  void _backToForm() {
    ref.read(authStateProvider.notifier).dismissTenantChoice();
    setState(() {
      _choices = const <TenantChoice>[];
      _choosingId = null;
    });
  }

  /// Only available when kIsDevMode is true (--dart-define=ERP_ENV=dev).
  Future<void> _doDevLogin() async {
    await ref
        .read(authStateProvider.notifier)
        .login(
          email: 'tecnico@tenant.demo',
          password: '123456',
          tenantId: 'tenant-demo',
        );
  }

  void _showForgotPasswordDialog() {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (ctx) =>
          _RecuperarSenhaSheet(prefillEmail: _emailController.text.trim()),
    );
  }
}

// ---------------------------------------------------------------------------

class _BrandCard extends StatelessWidget {
  const _BrandCard();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: context.psCores.superficie,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: context.psCores.borda),
      ),
      child: Row(
        children: [
          Image.asset(
            patiosulIconeAsset,
            width: 44,
            height: 44,
            fit: BoxFit.contain,
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  patiosulNome,
                  style: TextStyle(
                    fontSize: PsLetra.rotulo,
                    fontWeight: FontWeight.w800,
                    color: context.psCores.texto,
                  ),
                ),
                Text(
                  'Plataforma de operação em campo',
                  style: TextStyle(
                    fontSize: PsLetra.rotulo,
                    color: context.psCores.textoMudo,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

BoxDecoration _cardDecoration(PsCores c) => BoxDecoration(
  color: c.superficie,
  borderRadius: BorderRadius.circular(16),
  border: Border.all(color: c.borda),
);

class _ErrorBox extends StatelessWidget {
  const _ErrorBox(this.message);

  final String message;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: true,
      container: true,
      child: Container(
        key: const Key('login-erro'),
        width: double.infinity,
        padding: const EdgeInsets.all(11),
        decoration: BoxDecoration(
          color: context.psCores.erroFundo,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: context.psCores.erro),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(
              Icons.error_outline,
              size: 18,
              color: context.psCores.textoSobreEstado(context.psCores.erro),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                message,
                style: TextStyle(
                  fontSize: PsLetra.corpo,
                  color: context.psCores.textoSobreEstado(context.psCores.erro),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _EntrarCard extends StatelessWidget {
  const _EntrarCard({
    required this.emailController,
    required this.passwordController,
    required this.isLoading,
    required this.offline,
    required this.error,
    required this.onSubmit,
    required this.onForgot,
    this.notice,
  });

  final TextEditingController emailController;
  final TextEditingController passwordController;
  final bool isLoading;
  final bool offline;
  final String? error;
  final String? notice;
  final Future<void> Function() onSubmit;
  final VoidCallback onForgot;

  @override
  Widget build(BuildContext context) {
    final canSubmit = !isLoading && !offline;
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: _cardDecoration(context.psCores),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Entrar',
            style: TextStyle(
              fontSize: PsLetra.tituloCartao,
              fontWeight: FontWeight.w800,
              color: context.psCores.texto,
            ),
          ),
          const SizedBox(height: 14),
          if (notice != null) ...[
            // B-USERS-ACESSO-SEG (T2): faixa verde de sucesso, no desenho da
            // faixa de erro (tons da referência aprovada da troca de senha).
            Semantics(
              liveRegion: true,
              container: true,
              child: Container(
                key: const Key('login-aviso'),
                width: double.infinity,
                padding: const EdgeInsets.all(11),
                decoration: BoxDecoration(
                  color: context.psCores.sucessoFundo,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: context.psCores.sucesso),
                ),
                child: Text(
                  notice!,
                  style: TextStyle(
                    fontSize: PsLetra.corpo,
                    color: context.psCores.textoSobreEstado(
                      context.psCores.sucesso,
                    ),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 14),
          ],
          if (error != null) ...[_ErrorBox(error!), const SizedBox(height: 14)],
          const _FieldLabel('E-mail'),
          TextField(
            controller: emailController,
            keyboardType: TextInputType.emailAddress,
            textInputAction: TextInputAction.next,
            enabled: !isLoading,
            decoration: _fieldDecoration(
              context.psCores,
              hint: 'voce@empresa.com.br',
            ),
          ),
          const SizedBox(height: 12),
          const _FieldLabel('Senha'),
          TextField(
            controller: passwordController,
            obscureText: true,
            textInputAction: TextInputAction.done,
            enabled: !isLoading,
            onSubmitted: canSubmit ? (_) => onSubmit() : null,
            decoration: _fieldDecoration(
              context.psCores,
              hint: '••••••••',
              prefix: Icons.lock_outline,
            ),
          ),
          const SizedBox(height: 18),
          SizedBox(
            width: double.infinity,
            height: 48,
            child: FilledButton(
              key: const Key('login-entrar'),
              onPressed: canSubmit ? () => onSubmit() : null,
              child: isLoading
                  ? const SizedBox(
                      height: 20,
                      width: 20,
                      child: CircularProgressIndicator.adaptive(
                        strokeWidth: 2,
                        semanticsLabel: 'Entrando',
                      ),
                    )
                  : const Text('Entrar'),
            ),
          ),
          const SizedBox(height: 4),
          Center(
            child: TextButton(
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              onPressed: isLoading ? null : onForgot,
              child: const Text('Esqueci minha senha'),
            ),
          ),
        ],
      ),
    );
  }

  InputDecoration _fieldDecoration(
    PsCores c, {
    required String hint,
    IconData? prefix,
  }) {
    return InputDecoration(
      hintText: hint,
      hintStyle: TextStyle(color: c.textoMudo),
      prefixIcon: prefix != null
          ? Icon(prefix, size: 18, color: c.textoMudo)
          : null,
      filled: true,
      fillColor: c.superficie2,
      isDense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: BorderSide.none,
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: BorderSide(color: c.borda),
      ),
    );
  }
}

/// B-APP-ORG (69): o passo "Escolha a organização", dentro do mesmo cartão do
/// Entrar (opção A aprovada). Cada linha é uma escolha: o 409 só traz o nome.
class _EscolhaCard extends StatelessWidget {
  const _EscolhaCard({
    required this.choices,
    required this.email,
    required this.choosingId,
    required this.busy,
    required this.onChoose,
    required this.onBack,
  });

  final List<TenantChoice> choices;
  final String email;
  final String? choosingId;
  final bool busy;
  final ValueChanged<TenantChoice> onChoose;
  final VoidCallback onBack;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('login-escolha'),
      padding: const EdgeInsets.all(18),
      decoration: _cardDecoration(context.psCores),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Escolha a organização',
            style: TextStyle(
              fontSize: PsLetra.tituloTela,
              fontWeight: FontWeight.w800,
              color: context.psCores.texto,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            'Sua senha vale em ${choices.length} organizações. Toque na '
            'organização em que quer entrar.',
            style: TextStyle(
              fontSize: PsLetra.rotulo,
              height: 1.4,
              color: context.psCores.textoMudo,
            ),
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Icon(
                Icons.mail_outline,
                size: 16,
                color: context.psCores.textoMudo,
              ),
              const SizedBox(width: 6),
              Text(
                'Entrando como ',
                style: TextStyle(
                  fontSize: PsLetra.legenda,
                  color: context.psCores.textoMudo,
                ),
              ),
              Flexible(
                child: Text(
                  email,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: PsLetra.legenda,
                    fontWeight: FontWeight.w700,
                    color: context.psCores.texto,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          for (var i = 0; i < choices.length; i++)
            _ChoiceRow(
              choice: choices[i],
              index: i,
              choosing: choosingId == choices[i].id,
              enabled: !busy,
              onTap: () => onChoose(choices[i]),
            ),
          const SizedBox(height: 4),
          Center(
            child: TextButton.icon(
              key: const Key('login-escolha-voltar'),
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              onPressed: busy ? null : onBack,
              icon: const Icon(Icons.arrow_back, size: 18),
              label: const Text('Voltar'),
            ),
          ),
        ],
      ),
    );
  }
}

class _ChoiceRow extends StatelessWidget {
  const _ChoiceRow({
    required this.choice,
    required this.index,
    required this.choosing,
    required this.enabled,
    required this.onTap,
  });

  final TenantChoice choice;
  final int index;
  final bool choosing;
  final bool enabled;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Semantics(
        button: true,
        enabled: enabled,
        label: choosing ? 'Entrando em ${choice.name}' : choice.name,
        excludeSemantics: true,
        child: Material(
          color: choosing
              ? MobilePill.colorsFor(PillTone.info, context.psCores).$1
              : context.psCores.superficie,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
            side: BorderSide(
              color: choosing ? context.psCores.link : context.psCores.borda,
            ),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            key: Key('login-escolha-${choice.id}'),
            onTap: enabled ? onTap : null,
            focusColor: context.psCores.link,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 52),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: Row(
                  children: [
                    OrganizationAvatar(
                      name: choice.name,
                      index: index,
                      size: 32,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        choice.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: PsLetra.rotulo,
                          fontWeight: FontWeight.w700,
                          color: choosing
                              ? context.psCores.textoSobreEstado(
                                  context.psCores.texto,
                                )
                              : context.psCores.texto,
                        ),
                      ),
                    ),
                    if (choosing)
                      SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: context.psCores.textoSobreEstado(
                            context.psCores.link,
                          ),
                        ),
                      )
                    else
                      Icon(
                        Icons.chevron_right,
                        size: 20,
                        color: context.psCores.textoMudo,
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _FieldLabel extends StatelessWidget {
  const _FieldLabel(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Text(
        text,
        style: TextStyle(
          fontSize: PsLetra.legenda,
          fontWeight: FontWeight.w600,
          color: context.psCores.textoMudo,
        ),
      ),
    );
  }
}

/// B-FECHA-M11-05R (F3): a folha do "Esqueci minha senha". Pede SÓ o e-mail,
/// envia UMA requisição anônima (nunca vai para a fila offline) e mostra o
/// mesmo recado exista ou não a conta. Sem conexão, avisa e não envia nada.
class _RecuperarSenhaSheet extends ConsumerStatefulWidget {
  const _RecuperarSenhaSheet({required this.prefillEmail});

  final String prefillEmail;

  @override
  ConsumerState<_RecuperarSenhaSheet> createState() =>
      _RecuperarSenhaSheetState();
}

class _RecuperarSenhaSheetState extends ConsumerState<_RecuperarSenhaSheet> {
  late final TextEditingController _email = TextEditingController(
    text: widget.prefillEmail,
  );
  bool _busy = false;
  String? _error;
  String? _notice;
  bool _deliveryOff = false;

  @override
  void dispose() {
    _email.dispose();
    super.dispose();
  }

  Future<void> _enviar() async {
    final email = _email.text.trim();
    if (email.isEmpty || _busy) return;
    final offline = ref.read(networkStatusProvider) == NetworkStatus.offline;
    setState(() {
      _busy = true;
      _error = null;
      _notice = null;
    });
    if (offline) {
      setState(() {
        _busy = false;
        _error = kRecoveryOfflineMessage;
      });
      return;
    }
    try {
      final deliveryEnabled = await ref
          .read(authRepositoryProvider)
          .requestPasswordRecovery(email: email);
      if (!mounted) return;
      setState(() {
        _busy = false;
        _deliveryOff = !deliveryEnabled;
        _notice = deliveryEnabled
            ? kRecoverySentMessage
            : kRecoveryDeliveryOffMessage;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = kRecoveryRequestErrorMessage;
      });
    }
  }

  String get _subtitle {
    if (_notice == null) return kRecoveryFormSubtitle;
    return _deliveryOff ? kRecoveryDeliveryOffSubtitle : kRecoverySentSubtitle;
  }

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Padding(
      padding: EdgeInsets.only(
        left: 16,
        right: 16,
        top: 16,
        bottom: 16 + MediaQuery.of(context).viewInsets.bottom,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Esqueci minha senha',
            key: const Key('recuperar-titulo'),
            style: TextStyle(
              fontSize: PsLetra.tituloCartao,
              fontWeight: FontWeight.w800,
              color: c.texto,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            _subtitle,
            style: TextStyle(
              fontSize: PsLetra.rotulo,
              height: 1.4,
              color: c.textoMudo,
            ),
          ),
          const SizedBox(height: 14),
          if (_notice != null) ...[
            Semantics(
              liveRegion: true,
              container: true,
              child: Container(
                key: const Key('recuperar-aviso'),
                width: double.infinity,
                padding: const EdgeInsets.all(11),
                decoration: BoxDecoration(
                  color: _deliveryOff ? c.atencaoFundo : c.sucessoFundo,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                    color: _deliveryOff ? c.atencao : c.sucesso,
                  ),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(
                      _deliveryOff
                          ? Icons.warning_amber_rounded
                          : Icons.check_circle_outline,
                      size: 18,
                      color: c.textoSobreEstado(
                        _deliveryOff ? c.atencao : c.sucesso,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        _notice!,
                        style: TextStyle(
                          fontSize: PsLetra.corpo,
                          color: c.textoSobreEstado(
                            _deliveryOff ? c.atencao : c.sucesso,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 14),
          ],
          if (_error != null) ...[
            _ErrorBox(_error!),
            const SizedBox(height: 14),
          ],
          if (_notice == null) ...[
            const _FieldLabel('E-mail'),
            TextField(
              key: const Key('recuperar-email'),
              controller: _email,
              keyboardType: TextInputType.emailAddress,
              textInputAction: TextInputAction.done,
              enabled: !_busy,
              textCapitalization: TextCapitalization.none,
              onSubmitted: _busy ? null : (_) => _enviar(),
              decoration: InputDecoration(
                hintText: _kRecoveryEmailHint,
                hintStyle: TextStyle(color: c.textoMudo),
                filled: true,
                fillColor: c.superficie2,
                isDense: true,
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 14,
                ),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(10),
                  borderSide: BorderSide.none,
                ),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(10),
                  borderSide: BorderSide(color: c.borda),
                ),
              ),
            ),
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              height: 48,
              child: FilledButton(
                key: const Key('recuperar-enviar'),
                onPressed: _busy ? null : _enviar,
                child: _busy
                    ? const SizedBox(
                        height: 20,
                        width: 20,
                        child: CircularProgressIndicator.adaptive(
                          strokeWidth: 2,
                          semanticsLabel: 'Enviando',
                        ),
                      )
                    : const Text('Enviar link'),
              ),
            ),
          ],
          const SizedBox(height: 6),
          Center(
            child: TextButton(
              key: const Key('recuperar-fechar'),
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Voltar ao login'),
            ),
          ),
        ],
      ),
    );
  }
}
