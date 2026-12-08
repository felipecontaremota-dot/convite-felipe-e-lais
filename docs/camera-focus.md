# Leitor QR: captura e foco

## Evidência e limites do diagnóstico

A versão auditada usa `expo-camera ~57.0.6`. O `CameraScanner.tsx` original não informava `autofocus`. Em `expo-camera/build/utils/props.js`, a propriedade ausente vira `off`; o conversor em `web/WebCapabilityUtils.js` transforma `off` em `manual`. O hook `web/useWebCameraStream.js` sincroniza essa opção, e `web/WebCameraUtils.js` a aplica quando a track declara controle de foco. Portanto, câmeras compatíveis podiam receber foco manual sem que o operador o solicitasse. Esta é uma causa comprovada no código, não uma medição óptica de um telefone.

O caminho anterior solicitava a câmera traseira por `facingMode` preferencial, sem escolher uma lente nem pedir explicitamente resolução HD. Não é possível afirmar qual lente ou resolução cada aparelho entregou. A imagem enviada ao detector usava as dimensões intrínsecas do vídeo; o tamanho de 280 px do preview não provava redução da imagem de leitura. Não encontramos evidência de reinício contínuo provocado por renderizações normais. A decodificação (BarcodeDetector nativo ou ZXing via barcode-detector) não fixa o foco; a camada de captura do Expo podia fazê-lo.

## Correção

- No web, captura isolada por `getUserMedia`, com áudio desativado, câmera traseira preferencial, 1280×720 e 24 fps **ideais**, sem requisitos mínimos. Se o navegador recusar as preferências, há tentativa com constraints reduzidas.
- Enumerar câmeras somente após a permissão. Nomes de lente são pistas: priorizar traseira principal quando identificável, evitar ultrawide/macro/tele quando há alternativa clara. Manter a escolha nativa quando os nomes não informam a lente. IDs vêm exclusivamente da enumeração em memória.
- Se houver mais de uma câmera, oferecer seletor compacto. Parar o stream anterior antes de trocar. Nenhum zoom, distância focal ou exposição é forçado.
- Aplicar foco contínuo uma vez por track somente quando `getCapabilities()` declarar suporte. Ausência/rejeição desse controle preserva o stream e o comportamento nativo.
- Manter um único stream e um detector, com leituras sequenciais a cada 300 ms. Rerenderizações e confirmação de check-in pausam a leitura, sem reiniciar a câmera. Encerrar tracks ao fechar/desmontar/ocultar a página; retomar ao voltar.
- Vídeo `autoplay`, `muted`, `playsInline`, proporção preservada (`contain`). Detector recebe vídeo intrínseco, sem filtros, cortes ou ampliação artificial. Mesma biblioteca de decodificação já instalada, agora declarada diretamente.
- O caminho nativo Expo explicita `autofocus="on"`.

Não foram alterados tokens, RPCs, autorização, check-in, reversão, histórico, envio de agradecimento ou infraestrutura. Testes usam apenas demo ou PostgreSQL descartável; nenhum convidado real recebe check-in/e-mail.

## Diagnóstico local opcional

O botão recolhido “Diagnóstico da câmera” mostra navegador, preferências, resolução/fps/facing efetivos, nome da câmera, foco/zoom/exposição quando fornecidos, capacidades de foco, falhas categorizadas e número de aberturas. Campos ausentes significam que o navegador não os informou. Não comprova sozinho a identidade óptica da lente.

Não há upload de imagens, armazenamento de frames, logs de tokens ou persistência de IDs de câmera. Os dados aparecem somente na tela atual. Não compartilhar capturas contendo QR Codes reais.

## Validação física obrigatória após publicação

1. Android/Chrome e PWA instalado; iPhone/Safari e PWA instalado. Anotar modelo, versão do sistema e navegador.
2. Abrir “Ler QR Code” como Noivos e como Cerimonialista. Autorizar câmera. Conferir imagem proporcional e ajuste natural do foco, começando em aproximadamente 20–40 cm, com lente limpa e iluminação adequada.
3. Em aparelho com múltiplas lentes, se necessário selecionar outra câmera traseira sem fechar o modal. Conferir que não há duas câmeras simultâneas ou travamento. Não usar zoom digital para mascarar desfoque.
4. Com credencial de teste autorizada, validar sucesso apenas após resposta do backend; enquanto o modal de sucesso estiver aberto, não registrar outra leitura. “Ok” permite ler o próximo código sem reiniciar a câmera.
5. Código inválido e repetido devem manter seus tratamentos específicos. Não remover check-ins reais nem alterar RSVPs para testar. Evitar testes com credenciais reais que possam disparar agradecimento.
6. Fechar/reabrir; usar busca manual; trocar de página e retornar. Conferir desligamento da câmera e retomada normal.
7. Se persistir o desfoque, abrir o diagnóstico, retirar o QR do enquadramento e informar os dados textuais, modelo, câmera escolhida e se o aplicativo nativo da câmera focaliza o mesmo QR.

Câmera canvas/Y4M e WebKit de automação validam software e leitura, não nitidez/autofoco de um iPhone físico. A confirmação óptica final depende dos testes acima.
