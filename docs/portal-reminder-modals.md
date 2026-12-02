# Lembretes no convite digital — implementação e auditoria

## Escopo e fonte de verdade

As publicações imutáveis de `messages`, seus `message_recipients` efetivos, regras e agendamentos existentes continuam sendo as únicas fontes de conteúdo e destinatários. Não existe nova fila de envio, cópia de mensagens, campanha ou worker. O scheduler continua sendo o único responsável por disponibilizar publicações futuras. O fechamento não modifica `message_reads`: esse registro anterior representa a unidade familiar, e não a pessoa.

Leitura de produção em 01/12/2026 confirmou três publicações automáticas recuperáveis:

| Antecedência | Publicação UTC             | Destinatários congelados |
| ------------ | -------------------------- | ------------------------ |
| 30 dias      | 15/11/2026 19:00:03.955229 | 85                       |
| 20 dias      | 25/11/2026 19:00:03.777734 | 91                       |
| 15 dias      | 30/11/2026 19:00:04.139893 | 91                       |

São disponibilizadas apenas às pessoas presentes nos respectivos snapshots de destinatários, desde que ainda autorizadas no evento. Alterações posteriores de título/corpo da regra não reescrevem a publicação. Duas publicações de teste excluídas são ignoradas. Três mensagens antigas de conversa sem metadados de publicação não são promovidas artificialmente a lembretes. Os conteúdos atuais não têm imagens ou ações estruturadas; o renderizador preserva parágrafos, negritos, emojis, URLs HTTPS e imagens Markdown, quando presentes no próprio conteúdo. Não inventa informações, botões ou imagens.

## Migration incremental

Arquivo: `supabase/migrations/20261202000211_portal_reminder_modals.sql`.

- Tamanho: **16.540 bytes**.
- SHA-256: **015ebecdef1f00a7a83937de1083e821ad2a375e7a4e75c14d9f6fa4ad1cc461**.
- Transação única, `lock_timeout = 3s`, `statement_timeout = 45s`.
- Nenhuma migration histórica é modificada, reparada ou reaplicada.

### Operações de instalação

1. Índice UNIQUE `(event_id,id)` em `notification_schedules`, para suporte às chaves estrangeiras compostas. A PK existente em `id` já impede duplicidades; não é feita deduplicação de dados.
2. Duas tabelas privadas: `modal_settings` (preferência por regra/agendamento/publicação, com controle de versão) e `modal_receipts` (apresentação e fechamento por evento, publicação e pessoa).
3. As FKs dos registros auxiliares novos usam `ON DELETE CASCADE` para não impedir exclusões canônicas já existentes. Isso não remove qualquer dado na instalação nem cria uma nova operação de exclusão. Os eventos originais de auditoria permanecem no armazenamento anterior, inclusive após uma exclusão administrativa legítima.
4. RLS ativada nas novas tabelas; ausência de políticas de acesso direto, com revogações restritas aos novos objetos.
5. Helpers privados `modal_guest`, `modal_allowed` e view privada `modal_publications`.
6. Duas novas RPCs públicas, `portal_reminders` e `portal_reminder_settings`, executáveis por `authenticated`; cada função valida autorização real no evento. Sem acesso direto por `anon` ou `service_role`.
7. `CREATE OR REPLACE VIEW guest_activity_private.history`: preserva a projeção existente e acrescenta somente `reminder_title` ao final. Os campos, a recuperação histórica, a ordenação na RPC e as ACLs anteriores são preservados.

Todas as funções novas SECURITY DEFINER usam `search_path=pg_catalog` e objetos qualificados por schema. Não há alteração das políticas RLS anteriores nem substituição de `app_snapshot`, `app_mutate`, `admin_action`, scheduler, worker ou função de publicação.

Não existem DROP, TRUNCATE, DELETE, atualizações em massa, disparos, modificações de RSVP, contatos, convites, check-ins ou dados de After na instalação. INSERT/UPDATE dentro dos corpos das novas funções são operações futuras e autorizadas de preferência, confirmação e auditoria; não são executados ao instalar a migration. Os REVOKE protegem exclusivamente os objetos novos. A substituição da view é incremental, sem apagar dados de auditoria.

### Riscos e rollback

A criação do índice e das FKs pode disputar bloqueios brevemente com operações de gravação nas tabelas referenciadas. Se o bloqueio exceder três segundos ou a instalação exceder 45 segundos, a transação deve abortar integralmente. O teste local verifica rollback e preservação de dados, políticas, ACLs e corpos das funções públicas anteriores.

A preferência ausente significa habilitado: os três lembretes históricos elegíveis poderão ser apresentados no primeiro acesso após a publicação do frontend. Isso é deliberado e não reenvia mensagens externas. Se houver necessidade operacional de interromper um modal, ADMIN pode desativá-lo pela preferência própria, sem cancelar o envio ou apagar o histórico. Não se recomenda apagar tabelas de recibos como rollback.

Clientes antigos abertos devem ser atualizados após a publicação para reconhecer os novos tipos do histórico. Falhas de consulta dos lembretes fecham essa funcionalidade de forma segura, sem bloquear navegação/autenticação.

## Autorização e persistência

- A pessoa é derivada de `invitation_sessions.profile_guest_id`, validada contra convite ativo, evento e confirmação cadastral. A RPC exige correspondência com o `p_guest` esperado pela tela/fila, evitando que uma confirmação atrasada seja atribuída a outro integrante.
- Somente os destinatários efetivamente registrados na publicação podem consultar seu conteúdo. Relógio do backend impede liberação por alteração da data do aparelho.
- ADMIN configura apenas o próprio evento, com compare-and-swap de versão. CEREMONIALIST não recebe esses dados nem permissões novas.
- PENDING é somente leitura. PRESENT é chamado a partir do `Modal.onShow`. DISMISS é chamado no fechamento efetivo por X, botão ou mecanismo acessível equivalente. Clique externo não dispensa.
- PK por evento/publicação/pessoa e UPSERT condicional garantem idempotência, inclusive em sessões concorrentes. Fechamento não é tratado como leitura integral.
- Em perda de comunicação, somente IDs do fechamento são guardados na fila já existente da sessão. A consulta nova do modal não acrescenta conteúdo ao cache persistente nem o utiliza para autorizar apresentação; o cache anterior das demais telas é preservado. Outro dispositivo respeita o fechamento depois que o backend o confirmar; enquanto offline não existe garantia de sincronização entre aparelhos.
- Apresentação cujo reconhecimento não chegou ao servidor não é inventada posteriormente. Uma dispensa explicitamente enfileirada antes da retirada pode ser confirmada sem devolver conteúdo retirado.

## Frontend e prioridade

`PortalReminderGate` fica na raiz autenticada, com consulta privada em memória, revalidação ao retornar/focar e a cada 30 segundos enquanto visível. Funciona em sessão restaurada e PWA, sem pedir permissão de notificações. Aguarda confirmação cadastral, vídeo, surpresa dos padrinhos e outros modais. A fila é cronológica, um lembrete por vez, com indicador de posição. O rodapé de fechamento é fixo apenas nesse contexto; o conteúdo longo rola internamente.

A preferência `Exibir lembrete no convite digital` fica no módulo Notificações para regras, agendamentos e publicações compatíveis, sem alterar canais, conteúdo ou programação. A campanha especial de e-mail de dez dias permanece independente e intocada.

## Verificações

Os testes SQL/RLS usam PostgreSQL descartável: upgrade/rollback, integridade, destinatários congelados, autorização, eventos, relógio do servidor, família, múltiplos dispositivos, origem/regra/agendamento desativados, publicação histórica, ausência de marcação no fetch, idempotência, concorrência real e separação entre apresentação, fechamento e leitura. A regressão SQL completa também cobre After, campanha de dez dias, QR, check-in, RSVP e planejamento.

As evidências visuais são geradas por Playwright em `/tmp/portal-reminder-{320,390,768,1280}.png`, com imagem oficial existente usada somente no fixture local. São verificadas proporção natural da imagem, ausência de overflow e visibilidade integral do botão inferior.

Validação local concluída:

- 560 testes unitários em 43 arquivos: aprovados.
- 90 testes das funções e verificação Deno: aprovados.
- Regressão SQL/RLS completa: aprovada; upgrade final com exclusão canônica, auditoria e concorrência: aprovado.
- 362 testes Chromium de demonstração e autenticação: aprovados, incluindo os 12 cenários específicos de lembretes.
- Validação focada adicional dos controles ADMIN e da convivência com o feed anterior: três testes aprovados.
- Lint e TypeScript: aprovados, sem avisos do lint.
- Build/exportação web e validação dos assets, worker, cache privado, shell offline e captura nativa de instalação: aprovados.
- Inspeção visual em 320, 390, 768 e 1280 px: aprovada, com proporção da imagem e fechamento integralmente acessível.

WebKit não está instalado neste ambiente; não houve validação em Safari/iPhone físico. Os testes com dimensões de iPhone nesta execução usam Chromium. Nenhum teste cria notificações para convidados reais.

## Situação da publicação

A autorização expressa do usuário foi conferida contra o artefato original `20261201172213_portal_reminder_modals.sql`: 16.540 bytes, SHA-256 `015ebecdef1f00a7a83937de1083e821ad2a375e7a4e75c14d9f6fa4ad1cc461`. A aplicação pelo mecanismo gerenciado foi concluída e registrada sob a versão `20261202000211`. O arquivo novo foi apenas renomeado para corresponder ao histórico oficial, sem alteração de conteúdo. Nenhuma migration anterior foi reaplicada ou reparada.

A comparação anterior/posterior confirmou hashes idênticos dos convidados, RSVPs, mensagens, destinatários, funções públicas anteriores e suas ACLs, políticas RLS anteriores, configurações e convidados autorizados do After/Airbnb. As quatro funções novas possuem `search_path=pg_catalog`; helpers privados não são executáveis por clientes; as duas RPCs são acessíveis a `authenticated`, com autorização interna, e bloqueadas para `anon`. As duas tabelas privadas têm RLS e nenhum acesso direto por clientes.

Os três lembretes originais permanecem elegíveis com os respectivos 85, 91 e 91 destinatários congelados e ativos. Na verificação de publicação, 42, 46 e 46 desses destinatários já tinham confirmação cadastral; os demais serão contemplados após a identificação e confirmação obrigatória, sem perder a elegibilidade histórica. Preferência ausente significa exibição habilitada, sem alterar os registros originais. A instalação não gerou recibos fictícios nem apresentações. E-mail e Push gerais permanecem desativados; a campanha especial de dez dias continua `enabled=false`, `state=waiting`, `started_at=null`.

O advisor informa o desenho intencional de tabelas privadas com RLS sem políticas de acesso direto e RPCs SECURITY DEFINER autenticadas; as autorizações foram validadas nos testes SQL/RLS. Não foram ampliadas políticas anteriores. Nenhuma Edge Function precisa ser publicada para este recurso.

### Campanha especial de dez dias

Ela **não é automaticamente contemplada**: sua função `ten_day_email_work` cria exclusivamente jobs EMAIL com `ten_day_campaign_id` e contexto privado, sem criar uma publicação em `messages` com destinatários em `message_recipients`. Quando futuramente ativada, exigirá integração complementar, especificamente autorizada, para produzir a publicação interna com conteúdo e destinatários congelados. Isso é diferente da regra comum de antecedência de dez dias, que usa o publicador padrão e será contemplada após sua publicação efetiva. Esta entrega não altera nem ativa a campanha especial.

O commit e os workflows de publicação são acompanhados após essas verificações. Os testes funcionais em produção não registram apresentações ou dispensas em nome de convidados reais.

## Arquivos da implementação

- `app/_layout.tsx`
- `playwright.config.ts`
- `scripts/test-db.sh`
- `src/components/AdminModal.tsx`
- `src/components/GuestModal.tsx`
- `src/components/ui.tsx`
- `src/features/activity/domain.ts`
- `src/features/notifications/AdminRules.tsx`
- `src/features/notifications/GeneralNotifications.tsx`
- `src/repositories/api.ts`
- `src/storage/syncLabels.ts`
- `src/types/domain.ts`
- `tests/e2e/general-notifications-auth.spec.ts`
- `tests/support/postgres.ts`
- `docs/portal-reminder-modals.md`
- `scripts/portal-reminders-postflight.sql`
- `scripts/test-portal-reminders.ts`
- `src/components/modalPresence.ts`
- `src/features/notifications/portal/AdminModalSettings.tsx`
- `src/features/notifications/portal/PortalReminderGate.tsx`
- `src/features/notifications/portal/ReminderBody.tsx`
- `src/features/notifications/portal/api.ts`
- `src/features/notifications/portal/domain.ts`
- `supabase/migrations/20261202000211_portal_reminder_modals.sql`
- `tests/e2e/portal-reminders.spec.ts`
- `tests/portal-reminders.test.ts`

Os avisos globais anteriores do advisor não foram alterados, incluindo a proteção contra senhas vazadas desativada: [documentação Supabase](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection). Os avisos novos de [RLS sem política direta](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy) e [RPCs privilegiadas autenticadas](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable) correspondem ao desenho privado e à API validada, não a acesso irrestrito.
