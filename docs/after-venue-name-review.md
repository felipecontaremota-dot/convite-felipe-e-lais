# After — nome independente do espaço/local

Implementação na main. As alterações pendentes de notificações foram preservadas e não fazem parte deste artefato.

## Migration para autorização

- Arquivo aprovado: `20261202145804_after_venue_name.sql`.
- Arquivo alinhado ao histórico gerenciado: `supabase/migrations/20261202174720_after_venue_name.sql`.
- Tamanho: **4.786 bytes**.
- SHA-256: **f03d3f9b7ed07a4d489a627ea54a3cf798d302ed60f53fd2772b99be3b69bea8**.
- Destino previsto: `nwgyxmwaqckpghznbfzm`.
- Não depende da migration pendente das notificações.

A migration adiciona somente `after_private.settings.venue_name`, texto não vazio de até 120 caracteres, com default `AnaLu Eventos e Decorações`. Os valores anteriores de nome da tela, mensagem, endereço, coordenadas, URLs, visibilidade, disponibilidade, versão e convidados autorizados permanecem intactos na instalação.

As assinaturas de `after_snapshot(uuid)` e `after_save(uuid,integer,jsonb)` são preservadas. O snapshot inclui o novo campo somente para quem já possui acesso. O salvamento mantém a autorização ADMIN, o bloqueio da configuração, o controle de versão e todas as validações anteriores. Clientes já abertos que omitem `venue_name` preservam o valor existente. As ACLs, RLS e funções de autorização não são alteradas; ambas as RPCs continuam SECURITY DEFINER com `search_path=pg_catalog`.

Transação única, espera por bloqueio limitada a três segundos e execução a trinta segundos. Não há DROP, TRUNCATE, nova tabela ou atualização de dados de convidados. O DELETE presente no corpo de `after_save` já existia: sincroniza exclusivamente os convidados autorizados do After quando o ADMIN salva sua configuração. Ele não é executado durante a instalação da função, e sua lógica foi preservada.

## Frontend

O ADMIN edita o campo `Nome do espaço/local` na seção Localização do editor existente. O valor segue o mesmo `after_save` e é carregado pelo mesmo `after_snapshot`. O título externo e a navegação continuam usando `name`; somente o título do card recebe `venue_name`. O mapa incorporado conserva sua consulta anterior, e endereço, links, GPS e cópia permanecem iguais. A tela Local não foi alterada.

A pesquisa de convidados desse editor foi ordenada por nome usando `localeCompare` em pt-BR, sem diferenciar caixa/acentos na comparação. A busca, os rótulos e a seleção permanecem iguais; o array do snapshot não é modificado.

## Verificações

- 562 testes unitários da versão exata de publicação aprovados, sem incluir as alterações pendentes de notificações (a validação preliminar do workspace completo havia passado com 568).
- Teste SQL dedicado aprovado no baseline de produção, sem a migration pendente das notificações: upgrade/rollback, dados anteriores, políticas, ACLs, auditoria, isolamento, autorização, validação, compatibilidade com clientes antigos e controle de versão.
- Suíte SQL/RLS completa da versão isolada aprovada, incluindo regressões das notificações e a execução final do novo teste do After.
- 12 testes de navegador do After aprovados, incluindo desktop/mobile, salvamento/refresh, convidado autorizado, permissões, disponibilidade, links/GPS/cópia e ordenação com lista de origem invertida.
- Inspeção visual em 320/1280 px: título independente e campo editável, sem overflow. O iframe usa chave fictícia no teste, sem validação do mapa remoto real.
- Lint, TypeScript e build/export web finais aprovados. Os três cenários novos foram reexecutados e aprovados após acrescentar a asserção de URL idêntica do mapa incorporado.

Leitura de produção confirmou a ausência da nova coluna e da migration, com uma configuração After existente. As duas RPCs atuais possuem search_path pg_catalog, execução para authenticated e bloqueio para anon. Nenhuma escrita remota foi realizada.

## Arquivos deste ajuste

- `src/features/after/domain.ts`
- `src/features/after/AfterScreen.tsx`
- `tests/after-space.test.ts`
- `tests/e2e/after-space.spec.ts`
- `scripts/test-after-venue-name.ts`
- `scripts/test-db.sh` (inclui o teste e exclui a migration do baseline histórico)
- `supabase/migrations/20261202174720_after_venue_name.sql`
- Este relatório.

## Aplicação autorizada em produção

Tamanho e SHA-256 foram reconferidos e permaneceram idênticos aos aprovados expressamente. A aplicação gerenciada foi concluída e registrada como `20261202174720_after_venue_name`; somente o prefixo do arquivo foi alinhado à versão atribuída pelo Supabase, sem modificar seus bytes. Nenhuma outra migration foi aplicada.

A comparação anterior/posterior confirmou hashes idênticos das configurações anteriores do After, convidados autorizados, políticas RLS, convidados, RSVPs, eventos, recibos de notificações e demais funções. As duas RPCs mantiveram OIDs, ACLs, SECURITY DEFINER e search_path. A configuração preservou a versão 3 e o nome Airbnb; o novo campo contém AnaLu Eventos e Decorações. E-mail/Push permanecem desligados e a campanha permanece desativada, waiting e sem início registrado.

Não houve envio, alteração de convidados reais ou salvamento de configuração real durante os testes. A publicação de frontend é preparada separadamente, com somente os arquivos deste ajuste no índice Git e sem incluir a migration pendente das notificações.
