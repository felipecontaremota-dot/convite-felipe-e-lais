# Airbnb: classificação administrativa derivada

## Fonte de verdade e segurança

Não há migration, novo campo de convidado, nova tabela, atribuição manual ou alteração de permissões. A seleção existente em `after_private.allowed_guests` continua sendo a única fonte de verdade. O frontend reutiliza `AfterProvider`/`after_snapshot`, cujo objeto `management.guest_ids` é retornado exclusivamente ao ADMIN. O CEREMONIALIST não recebe essa lista nem o novo filtro de exportação.

Leitura de produção em 05/12/2026 encontrou **34 selecionados**, todos com vínculo válido em guests. A classificação deriva desses mesmos 34 IDs, individualmente; não se expande para familiares, confirmados ou todos os convidados em razão da modalidade de acesso. Também não depende da data de liberação, do nome da tela ou do nome do estabelecimento.

Não há persistência duplicada no snapshot de convidados, em tags editáveis ou em armazenamento local. Alterações feitas no editor do After atualizam o contexto compartilhado; outras sessões usam a revalidação periódica e por foco já existente. A classificação não concede acesso ao After, e sua exibição não altera a autorização no backend.

## Tela e exportação

- A tag neutra `Airbnb` reutiliza o componente Tag, antes do RSVP e das ações existentes.
- O Select existente recebe `Airbnb`; a pesquisa por pessoa/família e a ordenação canônica continuam iguais.
- O Excel reutiliza o mesmo botão, gerador, colunas e formatação. Aplica a busca/filtro da tela em interseção com os filtros do diálogo, usando todos os registros do snapshot. O novo filtro combina com as categorias existentes (OR dentro da categoria, AND entre categorias).
- Na coluna Tag do Excel, Airbnb é acrescentado à classificação existente, sem substituí-la.
- O diálogo informa a diferença de escopo: o Excel também respeita a tela; o PDF mantém os critérios anteriores e ignora Airbnb. Os filtros anteriores de PDF e a exigência de presença confirmada são preservados.
- A projeção PDF permanece fechada, sem coluna, observação, símbolo ou marcador de Airbnb. Nenhum convidado é removido por possuir a classificação.
- A tag sistêmica é ocultada por CSS somente na impressão. Não se altera o layout do PDF ou outras tags.
- Se a seleção privada do After não puder ser obtida, o Excel aguarda essa consulta para evitar uma classificação incompleta; PDF e demais funções continuam disponíveis. Não é criado cache privado adicional para contornar indisponibilidade.

## Testes

Cobertura unitária: seleção antiga/nova/removida, família, nome/data/modalidade independentes, papéis não autorizados, busca por nome/família, filtros combinados, preservação das demais tags, Excel real com 320 resultados e PDF real sem indicação de Airbnb e com todos os elegíveis anteriores.

Cobertura E2E: telas de 320/1280 px, tag antes da liberação, atualização pelo editor com recarga, Excel/PDF reais, impressão sem tag e preservando nomes, falha de consulta sem exportação incompleta, ausência de opção para CEREMONIALIST e regressões dos filtros/exportações existentes. Os testes usam somente convidados fictícios em PostgreSQL descartável.

Validação final do conteúdo isolado de publicação: **571 unitários e 32 testes de navegador aprovados**, além dos testes SQL/RLS existentes do After e do nome do espaço, lint, TypeScript, build/exportação/PWA. A inspeção visual confirmou a tag no padrão existente em 320/1280 px. O teste de atualização considera a página visível, pois o roteador conserva páginas anteriores ocultas no histórico.

## Arquivos

- `src/features/guests/airbnbTag.ts`
- `src/features/guests/adminDomain.ts`
- `src/features/guests/AdminGuests.tsx`
- `src/features/guests/GuestExportButton.tsx`
- `src/features/guests/guestExport.ts`
- `src/features/guests/guestExportFilters.ts`
- `src/features/guests/guestPdfData.ts`
- `tests/airbnb-tags.test.ts`
- `tests/guest-export-filters.test.ts`
- `tests/e2e/after-space.spec.ts`
- `tests/e2e/guest-export.spec.ts`
- Este documento.

As alterações pendentes de publicações unificadas de notificações são preservadas no workspace e não integram esta entrega. Nenhuma configuração real do After, lista de convidados, RSVP, check-in, notificação ou política é modificada por esta implementação.
