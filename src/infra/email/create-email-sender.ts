// B-EMAIL-SES — a escolha do remetente de e-mail transacional. Sem `EMAIL_DELIVERY_PROVIDER=ses` nenhum cliente do
// SES é criado e nada sai: o padrão é `disabled` (o convite responde 503 e a recuperação 202, como antes do bloco).
import { SesEmailSender } from "./ses-email-sender.js";
import { DisabledEmailSender, type TransactionalEmailSender } from "./transactional-email.js";

export type EmailDeliveryConfig = {
  readonly provider: "disabled" | "ses";
  readonly region: string;
  readonly fromAddress: string;
  readonly fromName: string;
  readonly configurationSetName: string;
  readonly timeoutMs: number;
};

export type EmailEnvSource = {
  readonly EMAIL_DELIVERY_PROVIDER: "disabled" | "ses";
  readonly EMAIL_SES_REGION: string;
  readonly EMAIL_FROM_ADDRESS: string;
  readonly EMAIL_FROM_NAME: string;
  readonly EMAIL_SES_CONFIGURATION_SET: string;
  readonly EMAIL_SEND_TIMEOUT_MS: number;
};

export function emailDeliveryConfigFromEnv(source: EmailEnvSource): EmailDeliveryConfig {
  return {
    provider: source.EMAIL_DELIVERY_PROVIDER,
    region: source.EMAIL_SES_REGION,
    fromAddress: source.EMAIL_FROM_ADDRESS,
    fromName: source.EMAIL_FROM_NAME,
    configurationSetName: source.EMAIL_SES_CONFIGURATION_SET,
    timeoutMs: source.EMAIL_SEND_TIMEOUT_MS,
  };
}

export function createTransactionalEmailSender(config: EmailDeliveryConfig): TransactionalEmailSender {
  if (config.provider !== "ses") return new DisabledEmailSender();
  return new SesEmailSender({
    region: config.region,
    fromAddress: config.fromAddress,
    ...(config.fromName ? { fromName: config.fromName } : {}),
    ...(config.configurationSetName ? { configurationSetName: config.configurationSetName } : {}),
    timeoutMs: config.timeoutMs,
  });
}
