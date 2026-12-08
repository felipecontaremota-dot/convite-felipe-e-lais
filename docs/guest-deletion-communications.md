# Exclusão de convidados e histórico de comunicações

## Causa confirmada

A exclusão administrativa usa `admin_action` → wrappers existentes → `messaging_admin_core`, com payload `guests: [{id, version, invitation_version}]`. O DELETE real falhava com SQLSTATE `23503`, constraint `thanks_context_event_id_guest_id_fkey`. O frontend mantinha apenas o código e substituía a mensagem técnica por uma genérica. Nenhuma permissão ADMIN/RLS estava faltando.

A FK sem ação de exclusão em `thanks_context`, introduzida no agradecimento, bloqueava a operação. Remover apenas essa FK ou trocar por CASCADE perderia o contexto: a FK anterior de `notification_jobs` também apagava jobs, tentativas, contextos de campanha e IDs dos provedores. Mensagens vinculadas ao convidado podiam ser apagadas, ou impedir a preservação dos jobs por sua própria FK.

## Solução incremental

`20261208171332_guest_deletion_communication_history.sql` cria `notification_private.guest_history`, uma identidade histórica privada por evento/UUID, com nome e data de exclusão. Faz backfill dos convidados existentes, sem alterar seus registros. Quatro FKs passam a referenciar essa identidade: guest_id de jobs/thanks_context e sender_guest_id/recipient_guest_id de mensagens. Não há cascade novo e nenhum campo público se torna nullable.

Um trigger mantém a identidade quando o convidado é criado/renomeado. Outro, antes da exclusão, marca a identidade como histórica e cancela jobs não admitidos. Sent/uncertain e leases admitidos são preservados; um FINISH já autorizado ainda pode gravar seu ID Resend após a exclusão. Uma admissão não pode ser desfeita atomicamente com um provedor externo: um envio já iniciado pode concluir. Os checks existentes de guest/check-in impedem nova admissão após a exclusão. Cancelamento não rearma credenciais ou agradecimentos. UUID histórico não pode ser reciclado em cadastro novo.

Dois triggers de inserção/mudança de destinatário exigem convidado ativo, com key-share locks, impedindo usar a identidade histórica para criar envios novos. Nenhuma RPC pública, regra de envio, autenticação, câmera, Cron ou pg_net é substituída.

A exclusão normal continua removendo contatos, RSVP, check-ins ativos, credenciais QR, sessões e vínculos ativos conforme as regras anteriores. Listas, contadores e exportações continuam vindo de `public.guests`; o histórico privado nunca é apresentado como convidado ativo. Auditoria anterior e novas evidências de exclusão são preservadas. Mensagens, jobs e tentativas anteriores permanecem com seus IDs originais.

## Segurança e instalação

Nova tabela com RLS e sem grants para public/anon/authenticated/service_role; funções de trigger SECURITY DEFINER com `search_path=pg_catalog` e EXECUTE revogado apenas para esses novos helpers. Políticas RLS, grants e corpos das RPCs existentes não mudam. O backfill e a troca das quatro constraints ocorrem na mesma transação, sem janela entre versões; FKs são validadas. Os DROP CONSTRAINT são exclusivamente substituições de metadados, não DELETE de registros. Limites: lock 3s, statement 30s, transaction 60s (PostgreSQL 17).

O SQL de instalação não exclui nenhum convidado. Os DELETE/UPDATE operacionais só executam quando o administrador usa o fluxo existente. O rollback antes do COMMIT é testado. Após exclusões reais, não fazer DOWN recolocando FKs para convidados ativos: os registros históricos devem continuar preservados; eventual ajuste exige nova migration incremental.

## Diagnóstico e testes

O frontend registra somente ação/código no console para falhas de exclusão; não registra payload, nomes, contatos, SQL, tokens ou PIN. FK/espera por lock/deadlock/timeout possuem mensagens específicas e seguras; os demais tratamentos continuam iguais.

`npx tsx scripts/test-guest-deletion.ts` usa PostgreSQL descartável, reproduz o erro antigo, verifica upgrade/rollback, RPCs/RLS inalteradas, exclusão individual/em lote/familiar, RSVP, check-in ativo/removido, agradecimento pendente/aceito, mensagens, IDs Resend, autorização, snapshots/contagens/exportação, QR inválido e concorrência em conexões independentes (exclusão vence e admissão vence). Nenhum provedor HTTP é chamado. E2E em `checkin-thanks.spec.ts` cobre exclusão via ADMIN em 320/1280 px, persistência após reload e erro seguro sem vazamento. Os testes antigos de câmera, agradecimento e cerimonial permanecem.

Não foi implementada exceção de reenvio de agradecimento. Não excluir convidados de produção por SQL para validar a correção; a exclusão final é feita pelo responsável na interface.

## Registro da aplicação

O SQL aprovado como `20261208155145_guest_deletion_communication_history.sql` foi aplicado pelo mecanismo gerenciado do Supabase, que registrou a versão `20261208171332`. Somente o nome do novo arquivo foi alinhado a esse registro. O conteúdo permanece com 6.850 bytes e SHA-256 `3793e9d9f803aa16d2df9d026b1b00887d5009054ba24351a4ed230bd2c01d48`. Nenhuma migration anterior ou registro histórico foi modificado.
