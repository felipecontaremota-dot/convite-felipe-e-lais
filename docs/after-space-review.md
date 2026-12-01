# After/Airbnb — implementação pronta para aprovação de produção

## Situação

Implementado diretamente na main, sobre origin/main `cec8e8599ef64c1f545e3048569872ae839ae22f`. Após a aprovação expressa dos dois artefatos, a migration foi aplicada pelo mecanismo gerenciado e a configuração inicial foi executada exatamente como autorizada.

O Supabase atribuiu a versão `20261201031022`, nome `after_guest_space`. Apenas o timestamp do arquivo local foi alinhado à versão oficial: o conteúdo aprovado como `20261201021335_after_guest_space.sql`, tamanho e SHA-256 permanecem intactos. Nenhuma migration anterior foi reaplicada ou reparada.

Os hashes de convidados, unidades de acesso, RSVPs, credenciais QR, check-ins, eventos/Local, papéis, credenciais de acesso, políticas RLS, funções públicas não alteradas, histórico anterior, regras de notificações, worker e campanha de dez dias permaneceram idênticos antes e depois da aplicação.

A configuração efetiva é Airbnb, SELECTED, somente a convidada identificada, disponibilidade imediata e mensagem/localização vazias. A validação por consultas das identidades existentes confirmou ADMIN autorizado, sessões da própria convidada autorizadas e demais convidados/CEREMONIALIST negados. Tentativas de edição por não administradores foram rejeitadas sem alterações de dados. A consulta sem identidade também não retorna conteúdo. Nenhum e-mail foi enviado e nenhum canal/campanha foi ativado ou alterado.

## Artefatos exatos

Migration no repositório: `supabase/migrations/20261201031022_after_guest_space.sql` (arquivo aprovado originalmente como `20261201021335_after_guest_space.sql`).

- Tamanho: **14.881 bytes**.
- SHA-256: `e767d035793c73d2fd50884fd4c20409bf0bc8d6a7b929feb7d7cb9dfcf22b24`.
- Produção prevista: projeto `nwgyxmwaqckpghznbfzm`, PostgreSQL 17.11.

Configuração inicial preparada separadamente em `/workspace/scratch/after-initial-configuration.sql`:

- Tamanho: **1.730 bytes**.
- SHA-256: `748afdbca71313f11bdd7bb32cbcc926bf344e86edb0251f43af4e839d91bbaa`.
- Apenas o registro único real de Lais Lorrane Cariolano Romão foi identificado. Nenhum nome ou UUID pessoal é condição permanente de autorização ou incluído no bundle.
- A transação confere novamente identidade única e configuração intocada, seleciona somente essa convidada, mantém nome Airbnb, liberação imediata e conteúdo/localização vazios. Acrescenta um registro de auditoria de configuração. Não altera convidados, famílias, sessões, RSVP ou credenciais.

## Operações e impactos

A migration cria after_private, settings, allowed_guests e quatro funções. As tabelas têm integridade referencial por evento, RLS e nenhum acesso direto pelos papéis da API. As duas RPCs públicas verificam autorização no servidor; a leitura retorna null quando não autorizada, e a edição exige ADMIN do evento e versão esperada.

CREATE OR REPLACE estende apenas record_guest_activity e guest_activity_private.history, mantendo assinatura, permissões e campos anteriores. AFTER é autorizado individualmente, conserva o nome histórico e mantém os mecanismos anteriores de idempotência, limite, sessão e dispositivo. A view recebe uma coluna final, screen_name. Não se reescrevem registros históricos.

REVOKE está limitado aos objetos novos e à revogação já existente de PUBLIC/anon na função de atividade. Nenhuma política RLS existente é alterada. Não há DROP/TRUNCATE nem DELETE executado durante a instalação. O único DELETE está no corpo da RPC de salvamento e revoga apenas vínculos do próprio After no evento administrado. As cláusulas ON DELETE CASCADE somente definem integridade dos novos objetos; não excluem dados na instalação.

A instalação usa transação única, lock_timeout de 3 segundos e statement_timeout de 30 segundos. A configuração inicial usa 3 e 15 segundos. Se um limite ou guarda falhar, ocorre rollback. Não serão reaplicadas migrations antigas nem reparado o histórico divergente.

Riscos residuais: funções privilegiadas exigem os predicados testados; alterações concorrentes podem exigir nova tentativa de salvamento; revogação no frontend reflete a próxima revalidação (até aproximadamente 30 segundos enquanto visível), embora novas consultas já sejam negadas pelo servidor. Informação já visualizada não pode ser apagada de capturas ou memória do próprio usuário. O código remove o conteúdo offline e não o persiste em storage ou service worker.

## Validações aprovadas

- `npm test`: **552 testes, 42 arquivos**.
- `npm run check:functions`: aprovado.
- `npm run test:functions`: **90 aprovados**; nenhuma Edge Function modificada.
- `npm run test:db`: regressão completa aprovada em PostgreSQL descartável, incluindo autenticação, RLS, família, RSVP, check-in/reversão, QR, auditoria, notificações, planejamento, exportação e campanha de dez dias.
- `scripts/test-after-space.ts`: instalação/rollback/integridade, quatro modalidades, isolamento individual/evento, convite inativo/arquivado, identidade não confirmada, relógio do servidor, revogação, edições concorrentes, snapshots privados e atividade idempotente aprovados.
- E2E: **41 cenários** de After, atividade, confirmação cadastral e campanha; **52 cenários** de After, Local, vídeo, mensagens, navegação e PWA. Há oito cenários em comum: **85 distintos**, todos aprovados.
- Após inspeção visual, os rótulos longos do novo formulário passaram a usar o modo vertical opcional do Choice existente. O padrão dos demais consumidores permanece igual. Os **8 cenários After foram repetidos e aprovados**, incluindo nome com 32 caracteres em 320 px e limites internos dos controles.
- Lint, TypeScript, build web e test:export novamente aprovados após esse ajuste.
- Teste nativo da exportação: bootstrap antes do beforeinstallprompt/React, evento confiável cancelado, zero erros de instalabilidade e service worker controlador.
- Regressão adicional de concorrência no frontend: reproduzida a sobrescrita de revogação após revalidação com formulário aberto; a versão esperada agora permanece a da abertura. O teste verifica rejeição da gravação antiga, preservação do rascunho e manutenção dos acessos revogados, sem alterar banco de produção.
- `git diff --check`: aprovado.

Capturas em 320, 390, 768 e 1280 px foram inspecionadas: navegação, formulário, seleção, programação e pré-visualização. O Google Maps externo é bloqueado no ambiente; a URL/integração foi validada, mas não se afirma carregamento real do serviço externo. Não houve teste em dispositivo físico.

## Arquivos

- app/_layout.tsx; app/after.tsx.
- src/components/ui.tsx.
- src/features/after/AfterProvider.tsx; AfterScreen.tsx; api.ts; domain.ts.
- src/features/activity/GuestActivityTracker.tsx; domain.ts.
- src/features/location/LocationScreen.tsx; GuestLocationActions.tsx; locationNavigation.ts; transportLinks.ts.
- supabase/migrations/20261201031022_after_guest_space.sql.
- scripts/test-after-space.ts; scripts/test-db.sh.
- tests/after-space.test.ts; tests/e2e/after-space.spec.ts; tests/support/postgres.ts.
- playwright.config.ts.
- docs/after-space.md; docs/after-space-review.md.

## Segurança e publicação

A instalação e a configuração aprovadas estão concluídas. RLS está habilitada nas duas tabelas privadas, sem SELECT/USAGE para anon, authenticated ou service_role. As RPCs públicas são executáveis por authenticated e negadas para anon; identidade e autorização são verificadas no corpo. A view mantém security_invoker=true.

O advisor identifica as duas RPCs SECURITY DEFINER executáveis por authenticated, comportamento intencional e testado para acessar estruturas privadas mediante autorização explícita. Identifica também RLS sem políticas nas duas tabelas privadas, utilizadas com negação total de acesso direto. Não foram ampliadas políticas existentes. Referências: https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable e https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy.

A publicação usa o push da main e os workflows já existentes Validate platform e Deploy GitHub Pages, sem mudanças de infraestrutura. Não há Edge Functions a publicar. A validação em dispositivo físico e o carregamento do Google Maps externo não foram realizados neste ambiente.
