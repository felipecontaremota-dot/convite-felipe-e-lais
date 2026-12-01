# After — espaço privado do evento

A rota estável é `/after`; o nome de apresentação inicial é **Airbnb** e pode ser alterado sem deploy.

## Configuração e acesso

ADMIN configura conteúdo, localização, convidados e liberação na própria tela. A pré-visualização usa os dados do formulário sem salvar nem conceder acesso. Os dados de Local/Villarejo não são alterados.

As modalidades são ADMINS, SELECTED, CONFIRMED e ALL. Para convidados, a identidade vem de `invitation_sessions.profile_guest_id`, vinculada à unidade ativa e à confirmação cadastral existente. SELECTED concede acesso por UUID individual, não por família. CONFIRMED consulta o RSVP individual. ADMIN não está sujeito à programação; CEREMONIALIST não recebe acesso.

A programação usa America/Sao_Paulo na interface e timestamptz/relógio do PostgreSQL na autorização. O cliente não recebe a configuração de visibilidade nem o horário antes de estar autorizado.

## Persistência e segurança

`after_private.settings` e `after_private.allowed_guests` têm RLS e nenhum acesso direto pelos papéis da API. `after_snapshot` retorna null para convidados sem autorização; `after_save` exige ADMIN do evento e versão esperada. O salvamento e os vínculos são atômicos; edições concorrentes não se sobrescrevem silenciosamente. O formulário mantém a versão de sua abertura mesmo quando a consulta é revalidada, impedindo que um rascunho antigo restaure autorizações já revogadas em outra janela. A leitura mantém a autorização e o conteúdo na mesma versão da configuração.

O frontend usa consulta própria em memória, com chave de sessão/perfil e coleta imediata ao perder observadores. O conteúdo não integra app_snapshot, armazenamento local, fila offline ou precache. Offline e falha de autorização retiram o conteúdo. Revalidação ocorre a cada 30 segundos enquanto visível e ao retornar à janela. Revogação impede imediatamente novas consultas no servidor; a interface reflete a mudança na próxima revalidação.

A atividade AFTER reutiliza record_guest_activity e o observador único da aplicação. O servidor valida o acesso, mantém idempotência/limite existentes e grava o nome da tela nos metadados. O histórico utiliza esse nome congelado, preservando os registros anteriores. Nenhuma recuperação ou reescrita histórica é executada.

## Migration incremental

Arquivo: `supabase/migrations/20261201031022_after_guest_space.sql`.

- Cria somente o esquema privado, duas tabelas e quatro funções novas.
- Acrescenta AFTER à função existente de atividade e uma coluna final à view privada de histórico, mantendo contratos, ACLs e campos anteriores.
- Não substitui app_snapshot, app_mutate, admin_action, autenticação, check-in, RSVP ou notificações.
- Configuração criada fechada (ADMINS), sem endereço ou mensagem fictícios.
- Não contém DROP, TRUNCATE ou remoção de registros durante a instalação. O DELETE dentro de after_save remove somente autorizações da própria funcionalidade no evento administrado.
- Transação única; lock_timeout 3s e statement_timeout 30s.

A seleção inicial de produção é uma configuração separada e atômica: apenas o UUID real previamente conferido de Lais Lorrane Cariolano Romão, SELECTED, disponibilidade imediata e campos de conteúdo/localização vazios. A rotina deve abortar se a identidade não for única ou a configuração já tiver sido modificada. Nenhum identificador dessa seleção é condição permanente do código ou incluído no bundle público.

## Verificação

`tests/after-space.test.ts`: normalização, conteúdo literal, independência de Local, links, timezone e histórico.

`scripts/test-after-space.ts`: instalação/rollback, integridade, RPCs anteriores, SQL/RLS/ACL, isolamento individual/evento, quatro modos, tempo confiável, concorrência de edições, revogação e atividade idempotente.

`tests/e2e/after-space.spec.ts`: navegação, configuração, pré-visualização em 320/390/768/1280px, ações de localização, sessão familiar, CEREMONIALIST, offline, revogação, relógio adulterado e liberação sem novo login. Dados e alterações desses testes usam exclusivamente PostgreSQL descartável.

O carregamento real de mapas depende do serviço Google e de sua chave configurada; uma inspeção com esse domínio bloqueado não comprova disponibilidade do serviço externo. Testes locais não equivalem a validação em aparelho físico.
