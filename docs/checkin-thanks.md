# Agradecimento pela presença

## Operação e segurança

O registro continua nas RPCs de check-in existentes (`app_mutate`/`admin_action`), com autorização, QR, RSVP, reversão e auditoria originais. Um trigger adicional **AFTER INSERT/DELETE**, não uma requisição do frontend, cria a solicitação na transação do check-in ou cancela a solicitação ainda não admitida. Não há backfill. Instalação e configuração inicial: **desativado**, assunto/corpo aprovados, imagem vazia.

São reutilizados `notification_jobs`, `delivery_attempts`, `audit_logs`, a Edge Function `dispatch-notifications`, o provider Resend e a autenticação do worker em Vault. Duas tabelas privadas guardam configuração por evento e contexto individual imutável. Não há nova tabela de check-in ou de publicações. `checkin_thanks=true` identifica os jobs EMAIL sem rule/message/campaign. O dispatcher geral não os reclama; a rota privada `checkin_thanks_tick` processa exclusivamente esses jobs, sem executar o agendador geral, Push ou modais.

Cada evento/convidado tem um único contexto e uma chave Resend `checkin-thanks:<evento>:<convidado>`. Pessoas diferentes com o mesmo e-mail têm solicitações distintas. O contato é o do próprio convidado; nunca se procura o endereço de um familiar/operador. Contato ausente/inválido e comunicação revogada são identificados sem bloquear ingresso. Se o contato mudar após a criação, o job é ignorado, evitando entrega a outro endereço com a mesma chave.

Lock order: convidado → configuração → contexto → job, coerente com registro/reversão. Claims usam SKIP LOCKED, versão da tentativa e lease de dois minutos. Antes do POST, START revalida check-in, ativação, contato, cancelamento e hash exato do payload (incluindo remetente). Resultado aceito é `sent`/“Aceito pelo Resend”, não “Entregue”. HTTP 429 permite tentativa segura com a mesma chave e payload; outras respostas ambíguas/timeouts ficam indeterminadas, sem reenvio automático. Falha definitiva encerra as tentativas; falha anterior à admissão pode ser repetida com backoff de 10 a 300 segundos, até seis tentativas. Lease abandonado sem admissão é recuperado; com admissão vira indeterminado.

A reversão anterior à admissão cancela o job. Um novo check-in pode rearmar somente um cancelamento sem admissão/aceitação/resultado indeterminado. Depois da admissão, há uma janela inevitável entre a última validação SQL e o POST: não se promete cancelar um envio já encaminhado. Resend aceito nunca é reenviado, mesmo após reversão e novo check-in. Não há chamadas externas síncronas na transação. Falha do wake-up mantém a fila. Uma falha interna na própria criação da fila preserva o check-in e registra `THANKS_QUEUE_ERROR`, visível ao ADMIN; esse incidente exige diagnóstico, sem reenvio arbitrário.

## Acionamento e latência

O trigger usa `pg_net`, que só inicia o HTTP após COMMIT, reutilizando endpoint/secret já configurados, sem expor o segredo. Cron separado `wedding-checkin-thanks`, a cada **30 segundos**, recupera solicitações pendentes. Em tick vazio/desativado, nenhuma Edge Function é invocada. O cron `wedding-notifications` (cinco minutos) e suas configurações ficam intactos.

Esperado: poucos segundos após COMMIT, sujeito a cold start, rede e carga; se o wake-up se perder, próximo tick em até aproximadamente 30 segundos, somado ao tempo do worker/provider. A solicitação ao Resend não garante horário de entrega na caixa de entrada. Respostas de erro usam backoff. Nenhum SLA de entrega é prometido.

## Configuração pelo ADMIN

1. Entrar como ADMIN/noivos, abrir **Notificações → Agradecimento pela presença**.
2. Conferir assunto e mensagem iniciais aprovados. `{{nome}}` recebe o primeiro nome, escapado; negrito `**...**`, itálico `*...*`, parágrafos e emojis são renderizados no mesmo template da prévia e do worker. Alterações valem para solicitações futuras; jobs existentes mantêm seu conteúdo.
3. Manter **Envio automático de agradecimento** desmarcado durante a conferência.
4. Imagem opcional: Supabase Dashboard → projeto correto → Storage → `convites-assets` → Upload. Sugestão `agradecimento-presenca-horizontal.png`, PNG (ou JPEG), aproximadamente **1200×500**, proporção **12:5**, mantendo a proporção original. Não é necessário criar bucket ou alterar políticas.
5. Copiar a URL pública do objeto para **Imagem de cabeçalho do agradecimento (opcional)**, no mesmo projeto, e salvar. Não são aceitas URLs privadas, com token/query ou de outros serviços. Conferir acesso HTTP e Content-Type image/png/image/jpeg. A Edge Function valida origem/tipo/assinatura antes de usar a arte. Imagem ausente/inacessível é omitida sem bloco vazio. Nenhuma arte foi produzida/uploadada nesta implementação.
6. Salvar e abrir **Pré-visualizar agradecimento**. Conferir em mobile/desktop, negritos, assinatura, data e imagem.
7. Informar nome fictício e um endereço controlado, clicar **Enviar teste de agradecimento**. Funciona com automático desativado, não cria check-in/job definitivo/Push/modal. Máximo cinco solicitações de teste por evento/hora, com reserva idempotente por request. Não reenviar indiscriminadamente após resultado indeterminado: primeiro conferir Resend.
8. Resend Dashboard → Emails: conferir destinatário controlado, assunto, ID e status. Verificar caixa de entrada e spam. “Aceito” não equivale a “entregue”. Não há webhook novo.
9. **Ver resultados do agradecimento** mostra nome, contato individual, horários em America/Sao_Paulo, status, tentativas, razão e ID do provedor. O resumo diferencia cancelados e contatos ausentes/inválidos. Incidentes de fila exigem diagnóstico antes de ação manual. CEREMONIALIST não tem seção/RPC/contatos adicionais.
10. Após aprovação dos testes práticos, marcar o automático e **Salvar agradecimento**. Não é preciso novo deploy. Somente check-ins posteriores criam solicitações; não há botão de disparo retroativo. Desmarcar e salvar interrompe novas solicitações e impede novas admissões pendentes; envio já admitido não pode ser desfeito.

## Infraestrutura

| Sistema        | Configuração                                                                                                                    | Intervenção manual                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database       | migration incremental `20261207192400_checkin_thank_you_email.sql`; contexto privado, trigger, RPCs restritas e filtro do claim | somente se a aplicação gerenciada exigir aprovação específica                                                                                               |
| Edge Functions | `dispatch-notifications`, rota transacional e ações ADMIN autenticadas                                                          | nenhuma troca de credencial                                                                                                                                 |
| Cron           | novo `wedding-checkin-thanks`, 30 segundos, wake-up condicionado; cron geral preservado                                         | nenhuma ativação geral de E-mail/Push necessária                                                                                                            |
| Storage        | bucket existente `convites-assets`, imagem opcional                                                                             | upload posterior da arte e cadastro da URL                                                                                                                  |
| Resend/domínio | provider/remetente/domínio existentes                                                                                           | conferir teste posteriormente; não criar conta/plano novo                                                                                                   |
| Secrets        | reutiliza `EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM`, SUPABASE_URL e segredo Vault; não são alterados/expostos             | se o indicador Resend estiver indisponível, administrador conferir nomes/configuração em Supabase → Edge Functions → Secrets; não revogar chaves existentes |
| ADMIN          | configuração inicialmente desativada, template aprovado, imagem vazia                                                           | revisar, testar e ativar posteriormente                                                                                                                     |
| GitHub         | commit/push main, Validate platform e GitHub Pages                                                                              | acompanhar relatório da execução                                                                                                                            |

`worker_ready` indica configuração do worker; `provider_ready` indica presença das variáveis necessárias, não valida credencial remota sem envio. A confirmação real do remetente e recebimento depende do teste controlado posterior. Nenhum e-mail real é enviado pelos testes automatizados.

## Teste completo seguro, sem convidados reais

A regressão SQL automatizada é `npx tsx scripts/test-checkin-thanks.ts`: faz upgrade/rollback da base anterior, ADMIN e CEREMONIALIST, manual/QR, isolamento/RLS, contatos, duplicidade/concor­rência, reversão, leases, falhas e auditoria em PostgreSQL exclusivo descartável. Não conecta a Supabase PROD. Testes de função simulam o provider. E2E usa a mesma base descartável e mock da fronteira Resend.

Roteiro adicional completo:

```sh
# No diretório do repositório. Requer Docker local e dependências instaladas.
# Sem --send: não envia e-mail, não depende de chaves e não acessa Supabase remoto.
npx deno run --config supabase/functions/deno.json --allow-env --allow-read --allow-run scripts/checkin-thanks-controlled.mjs
```

O script cria uma base/usuários/convidado fictícios locais, ativa SOMENTE a configuração local, registra check-in, reclama a fila, executa o **mesmo deliverThanks**, confirma resultado, tenta check-in repetido e verifica ausência de segundo job. Em `finally`, remove somente o banco/container exclusivo que criou. Nunca limpa tabelas de produção. Uma interrupção abrupta pode deixar um container com prefixo `wedding_browser_`; identifique o nome exato dessa execução antes de removê-lo, sem prune global.

Para um teste prático posterior realmente atravessar Resend e chegar à caixa controlada, o responsável pode executar explicitamente o mesmo roteiro em máquina segura, com configuração existente de Resend fornecida por mecanismo privado (`EMAIL_PROVIDER=resend`, `EMAIL_API_KEY`, `EMAIL_FROM`), acrescentando autorização dupla:

```sh
# SOMENTE posterior e por decisão explícita. Não imprimir nem versionar secrets.
ALLOW_CONTROLLED_THANKS=yes npx deno run --config supabase/functions/deno.json --allow-env --allow-read --allow-run --allow-net=api.resend.com scripts/checkin-thanks-controlled.mjs --send --email=SEU_ENDERECO_CONTROLADO
```

Cada execução explícita cria um destinatário local novo e poderá enviar UM e-mail. O teste não aparece no Supabase PROD: registros ficam na base local e no Resend. Conferir o ID retornado em Resend → Emails e recebimento/spam. A prova de fila/auditoria é feita antes da limpeza local. A funcionalidade pública não é ativada nem consome o envio de convidados reais. Nunca colocar credenciais de banco PROD nesse comando. Se não houver acesso privado à chave do provider, usar inicialmente o teste ADMIN e a regressão simulada; não extrair secrets de logs nem criar convidados fictícios em produção.

## Artefato e reversão de instalação

Ver `checkin-thanks-migration-review.md`. O teste aplica a migration com ROLLBACK e verifica ausência dos objetos novos, depois instala e verifica preservação. Após publicação, reversão operacional é desativar o controle ADMIN, sem apagar histórico ou executar DOWN destrutivo. Nada altera migrations históricas ou a migration local de publicações unificadas ainda pendente.
