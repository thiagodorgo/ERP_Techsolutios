-- Recibo opcional do aceite, gravado junto ao autor, instante e OS do pedido.
ALTER TABLE authority_removal_requests ADD COLUMN receive_client_action_id VARCHAR(128);
