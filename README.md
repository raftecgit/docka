# Docka

Agendamento de caminhões para terminais portuários, armazéns e pátios, em português, espanhol e inglês.

| Pasta | O que é |
|---|---|
| `db/` | Migrações do PostgreSQL, **001 a 025**, aplicadas nesta ordem. |
| `packages/shared` | Regras compartilhadas entre web, API e app: CNPJ, esquemas `zod` dos formulários e do login, e tipos. |
| `packages/i18n` | Catálogos de texto `pt-BR`, `es` e `en` e o verificador `check.mjs`. |
| `apps/api` | API NestJS 11. Login com sessão, permissões por perfil e isolamento por cliente (RLS). |
| `apps/web` | Web Next.js 15. As URLs levam o idioma: `/pt-BR/…`, `/es/…`, `/en/…`. |
| `scripts/dev-seed.sql` | Dados de **desenvolvimento**: clientes, instalações, usuários e empresas de teste. |

## Instalação do zero

Pré-requisitos: Node.js 20 ou 22 e PostgreSQL 16.

```bash
# 1. Banco (no Linux, rode como o usuário postgres do sistema)
sudo -u postgres createdb docka
for f in db/0*.sql; do sudo -u postgres psql -d docka -v ON_ERROR_STOP=1 < "$f" || break; done
sudo -u postgres psql -d docka < scripts/dev-seed.sql

# 2. Configuração
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local

# 3. Dependências, build e execução (um terminal para cada)
npm install
npm run build
npm run start -w @docka/api      # API em http://localhost:3001/api
npm run start -w @docka/web      # web em http://localhost:3100
```

Depois abra http://localhost:3100.

**Atualizar** (o código fica em github.com/raftecgit/docka, privado):

```bash
cd ~/docka && ./scripts/atualizar-local.sh
```

Baixa a versão nova (`git pull`), aplica só as migrações que faltam (anotadas em `deploy_migrations`, como na VPS), renova os dados de demonstração, compila e sobe API e web em segundo plano (logs em `~/docka/logs`). Os arquivos `.env`, `.env.local` e `apps/api/storage` não vão para o GitHub (`.gitignore`).

## Logins de teste

A senha de todos é `Docka@2026!`.

| E-mail | O que mostra |
|---|---|
| `ana@docka.dev` | Administradora com duas instalações: escolhe STS01 ou STS02 ao entrar. |
| `carlos@docka.dev` | Operador de gate de STS01. Entra direto e vê os cadastros só para leitura. |
| `bruno@docka.dev` | Administrador de outro cliente. Não enxerga nada do Terminal Santos. |
| `multi@docka.dev` | O mesmo e-mail em dois clientes: o sistema pergunta em qual entrar. |
| `transportadora@docka.dev` | Gestor da transportadora Rodolog Sul no STS01: entra direto no **portal** e vê só os dados da própria empresa. |
| `vpc@docka.dev` | Operador de pátio / VPC no STS03: executa as ordens de serviço, lavagem e BMSB. |
| `fitossanitario@docka.dev` | Fiscal fitossanitário no STS03: liberação do BMSB. |
| `cegonha@docka.dev` | Rodolog Sul no terminal de veículos (STS03): agenda cegonhas com a lista de VINs, só para a própria empresa. |
| `bloqueio@docka.dev` | Usado pelo teste automático de bloqueio por tentativas. |

**App do motorista** (`/motorista`, no celular): CPF `742.951.368-91` (Rafael Souza, Rodolog Sul) e o código de 6 dígitos. Sem provedor de SMS, o código fica em Cadastros › Caixa de saída; com `DRIVER_CODE_ON_SCREEN=true` na API ele aparece na própria tela (só demonstração).

## Telas prontas

Os cadastros ficam em **Cadastros**; as janelas do gate e a programação de navios ficam em **Janelas**; os agendamentos em **Agendamentos**; o recebimento de exportação por navio em **Navios e bookings**; o console do gate em **Gate**; os arquivos EDI e conectores em **Integrações**; o armazém (carga solta e CFS) em **Armazém**; cegonhas e pátio de veículos em **Veículos**; caminhões-tanque e tancagem em **Granéis líquidos**; tombadores, silos, bicas e tulhas em **Granéis sólidos**; composições, linhas e vagões em **Ferrovia**; o painel da operação em **Painel**, que é a página inicial de quem tem `dashboard.view`. O menu mostra só o que o perfil da sessão pode abrir. Usuários de transportadora entram no **Portal da transportadora** (menu Minha transportadora).

| Tela | O que faz | Permissões |
|---|---|---|
| Empresas | Transportadoras, armadores, despachantes, exportadores e ferrovias, com contatos e histórico. | ver `registry.view` · alterar `registry.manage` |
| Motoristas | Cadastro com CPF (ou documento estrangeiro), CNH e transportadoras. Também envio de documentos (CNH, MOPP, ASO, selfie…), aprovação ou reprovação com motivo, aprovação do motorista e histórico. | ver/alterar como acima · aprovar `drivers.approve` |
| Veículos e placas | Cavalos, caminhões e carretas: placa Mercosul ou antiga, RENAVAM, transportadora, certificados (CRLV, ANTT, CIPP…) com validade e arquivo, bloqueio no terminal e histórico. | `registry.view` / `registry.manage` |
| Instalações | Terminais, armazéns e pátios do cliente: código, tipo, recinto alfandegado, fuso e se está em operação. Uma instalação fora de operação some da escolha na entrada. | ver `registry.view` · alterar `facilities.manage` |
| Usuários | Criar usuários por **convite por e-mail** (a pessoa cria a própria senha) ou com senha temporária, dar perfis por instalação (com validade opcional), desativar, desbloquear, reenviar convite, mandar link de nova senha, gerar nova senha temporária, encerrar sessões e ver histórico. | `users.manage` |
| Caixa de saída | Todos os e-mails do cliente (convites, nova senha, avisos) com a situação de cada um, prévia e reenvio. | `notifications.outbox` (administrador) |
| Perfis e permissões | Os perfis do sistema ficam só para leitura e podem ser copiados. Os perfis próprios têm uma matriz de permissões por módulo e mostram quantos usuários usam cada um. | `users.manage` |
| Logs de usuários e acessos | Entradas no sistema, sessões abertas (com opção de encerrar), alterações em cadastros e alertas de segurança. Exporta CSV. | ver `audit.view` · encerrar sessão e resolver alerta `security.manage` |

### Cadastros genéricos (16 cadastros, uma só engrenagem)

Tipos de operação, Áreas e pistas, Posições/tanques/silos, Equipamentos, Lista de bloqueio, Navios, Mercadorias,
Especificações de qualidade, Portos, Tipos de contêiner ISO, Tipos de vagão, Vagões, Locomotivas, Linhas férreas,
Requisitos para motoristas e Tarifas.

- **Descrição única:** cada cadastro é descrito uma vez em `packages/shared/src/catalog.ts`, com campos, tipos, obrigatoriedade, limites, listas de opções, referências, campos que só aparecem em certos casos (ex.: "Pistas" só para gate e doca), campos que não mudam depois de criados, abas e permissões.
- **API única:** `apps/api/src/catalog` monta validação, SQL, histórico e listas de opções a partir dessa descrição. Ela também confere se cada referência é do mesmo cliente (a chave estrangeira do banco não confere isso) e se a área escolhida pertence à instalação escolhida.
- **Tela única:** `apps/web/src/features/catalog/CatalogScreen.tsx` desenha lista, abas, filtros, formulário e histórico a partir da mesma descrição.
- **Textos:** ficam em `packages/i18n/catalog_texts.py`. `npm run check:i18n` falha se faltar o texto de algum campo, opção, aba ou dica nos 3 idiomas.

### Portal externo: consultas (Consultas) e documentos aduaneiros (Cadastros › Documentos aduaneiros)

Fases 0 e 1 do escopo dos perfis externos (o plano completo está no Whiteboard). Quem entra pelo menu **Consultas** (`partner.portal`):

| Perfil (tipo da empresa) | Vê |
|---|---|
| Importador / exportador (`cargo_owner`) | a própria carga: documentos em que é o dono e contêineres desses documentos ou dos seus bookings |
| Despachante (`customs_broker`) | documentos em que consta como despachante e os dos clientes que o autorizaram (vínculo vivo) |
| Armador (`shipping_line`) | contêineres e navios da sua linha |
| Receita Federal (`authority`) e equipe do terminal | tudo do recinto |
| Agente de carga, operador logístico, TRA | por ora, navios e tabelas de apoio |

- **Consultas (motor único):** deadline de navios, portos e TRAs, estoque de contêineres (importação/exportação), container tracking (linha do tempo: entrada, presença de carga, registro, averbação, desembaraço, agendamento, saída), monitoramento de carga, estoque do despachante (contêineres e carga solta), monitoramento de carreta (gate segurança, gate operações, tempo entre gates, permanência), agendamentos do recinto (Receita), relatórios de descarga e de contêiner, painel de performance e ocupação do terminal. Colunas e filtros ficam descritos uma vez em `packages/shared/src/external.ts` (`QUERY_DEFS`); o SQL de cada consulta em `apps/api/src/external/queries.ts`; o recorte por empresa em `scope.ts`. A pessoa escolhe as colunas (ficam guardadas no navegador), ordena e exporta CSV.
- **Vínculos:** o importador/exportador autoriza (e revoga) despachantes pelo portal, com prazo opcional; o despachante vê quem o autorizou. Vínculo revogado ou fora do prazo deixa de dar acesso na hora. A equipe gerencia todos com `partner.manage`. Já existem os tipos "transportadora de vazios" (armador) e "transportadora do TRA" para as próximas fases.
- **Documentos aduaneiros** (equipe, `customs.docs`): BL, HBL, CE, DI, DUIMP, DSI, DA, DTA, PCI, DU-E e CTAC, com dono, despachante, armador, navio, regime, canal, CIF, contêineres e lotes. As etapas (presença de carga, registro, averbação, desembaraço, entrega) são confirmadas aqui, em ordem e sem data futura, com histórico. **Ainda não há integração com Siscomex, Portal Único/CCT, Mercante ou SEFAZ**: o portal mostra o que o terminal confirmou.
- **Notas fiscais:** ficam no SAV (fase 2, abaixo).
- **Usuários de demonstração:** `importador@`, `exportador@`, `despachante@`, `armador@` e `receita@docka.dev`, senha `Docka@2026!`. Usuários novos desses perfis são criados em Cadastros › Usuários (tipo Cliente ou Órgão público, com a empresa e o perfil correspondente).

### SAV: as 26 operações, registro eletrônico, notas fiscais e averbação (menu SAV)

Fase 2 do escopo (migração `026_sav_completo.sql`). O SAV é o agendamento do Docka: o menu **SAV** reúne os passos que precisam acontecer **antes** de agendar, e o agendamento continua em Agendamentos (equipe) ou Minha transportadora.

| Tela | Quem usa (permissão) | O que faz |
|---|---|---|
| As 26 operações | todos com SAV | D01–D13 (entrega no porto) e P01–P13 (retirada): chave, passos obrigatórios e caminho no terminal |
| Registro eletrônico | transportadora (`sav.registration`) | contêiner importação (DI/DUIMP/DSI/DA), cabotagem (CTAC), DTA, DDC e carga solta: documento já cadastrado no terminal, até 2 contêineres (2 só com carreta de 2 bugs), lacres, placa, reboque, motorista, CTRC e NF de transporte |
| Notas fiscais | exportador, despachante, operador logístico, transportadora (`sav.nf`) | NF de contêiner de exportação, de carga solta (itens por NCM) e de cabotagem (com termo de ciência). A chave de acesso é conferida pelo dígito verificador e preenche número, série e CNPJ; dá para ler o código de barras pela câmera onde o navegador permite |
| Booking de carga solta | exportador, despachante (`sav.booking`) | finalidade (ova direta, via armazém, break bulk, ferrovia, roll trailer, ova no exportador), booking mãe/filho, navio, POD/FND, contêineres por tipo, IMO/ONU; a situação (sem NF, com NF, ova…) é calculada |
| Averbação | despachante (declaração, cabotagem, PCI) e transportadora (só PCI) (`sav.averbacao`) | pedido ao terminal; o PCI traz os contêineres dos CEs informados |
| Liberação documental | equipe (`sav.release`) | confere cada documento do registro (OK/NOK); com todos OK o registro fica **liberado para agendamento**. Decide as averbações: averbar (grava a averbação no documento aduaneiro e libera para a transportadora), divergência ou negar (pedem motivo) |

- **No agendamento:** o formulário tem o campo *Operação do SAV*. Escolhida a operação, o Docka confere a chave (contêiner, booking, documento do tipo certo ou navio) e os passos: sem registro/NF/booking/averbação o agendamento é recusado; com o registro ou a averbação ainda aguardando o terminal, o agendamento fica **pendente de liberação** e é confirmado sozinho quando o terminal libera (e volta a pendente se um documento virar NOK).
- Registro agendado fica preso ao agendamento; cancelar o agendamento devolve o registro para liberado/aguardando. *Entre gates* e *concluído* vêm da visita do caminhão.
- Tipos de operação novos: `IMP_FULL_IN` (retorno de contêiner/DTA), `SCAN_WEIGH` (pesagem scanner) e `EMPTY_RELEASE` (vazios armador, cross docking, desova), com janelas na demonstração.
- **Notas fiscais e faturamento:** o Docka não emite nota. As notas de serviço do terminal continuam no sistema de billing; o portal só vai consultá-las (base de consulta, próxima etapa).
- **Ainda não há integração com Siscomex, Portal Único/CCT, Mercante ou SEFAZ** (combinado para a próxima fase): a conferência OK/NOK é feita pela equipe do terminal.
- Demonstração: registros RE-900001 (liberado) e RE-900002 (aguardando, DI NOK) da Rodolog, booking CSPLA0001 com a NF 4471 do Café Planalto, averbações AV-900001 (aguardando) e AV-900002 (divergência) da Santos Despachos.

### Solicitações ao terminal (menu Solicitações)

Fase 3 do escopo (migração `027_solicitacoes.sql`). Um motor só atende os pedidos que os clientes fazem ao terminal: cada tipo é uma definição em `packages/shared/src/requests.ts` (quem pode pedir, campos, termo de ciência, anexo, se o terminal marca data). A tela monta o formulário e a API confere os dados a partir dela; um tipo novo é uma entrada nesse arquivo mais os textos.

| Grupo | Tipos | Quem pede |
|---|---|---|
| Importação | posicionamento (vistoria, amostra, pesagem, órgãos), desova para armazém, desova DDC, redestinação | importador, despachante |
| Exportação | recebimento antecipado, transferência de contêiner, troca de sacado (DUE/RUC/MRUC), desistência de exportação, certificado VGM | exportador, despachante (recebimento antecipado também a transportadora; desistência também o armador) |
| Documentos | protocolo MAPA, upload NVOCC, pré-averbação de transbordo | importador, despachante (pré-averbação: armador) |

- **Quem pede** (`requests.create`) escolhe o tipo, preenche, aceita o termo quando há e anexa PDF ou imagem quando pedido. O despachante pode pedir em nome de um cliente que o autorizou; o cliente vê o pedido. Pedido por contêiner confere se ele está no terminal; não deixa abrir dois pedidos iguais em aberto.
- **Fila de atendimento** (`requests.handle`, administrador e supervisor): do mais antigo para o mais novo, com contagem por tipo. O terminal **aceita** (posicionamento, desovas e recebimento antecipado pedem data e hora), **pede correção**, **recusa** (correção e recusa pedem motivo) ou **conclui**. Quando há correção pedida, o solicitante ajusta os dados e reenvia, e o pedido volta para a fila.
- Cada passo fica no histórico e **avisa os usuários da empresa que pediu** (sininho e, conforme a preferência, e-mail). O aviso abre a solicitação.
- O Docka registra o pedido e a resposta; a execução (TOS, Siscomex, MAPA) continua com a equipe do terminal. Não há integração automática.
- Demonstração: SR-900001 (posicionamento, Santos Despachos para a Importadora Atlântica, aguardando), SR-900002 (desova, aceita com data), SR-900003 (recebimento antecipado do Café Planalto, com correção pedida) e SR-900004 (troca de sacado, concluída).

### Financeiro (menu Financeiro)

Fase 4 do escopo (migração `028_financeiro.sql`). **As notas e faturas continuam sendo emitidas pelo sistema de billing**; o Docka guarda uma base de consulta e não emite nada.

| Tela | Quem usa | O que faz |
|---|---|---|
| Notas de importação | importador, despachante, TRA | consulta específica (tipo e número do documento, NF, NFS-e) ou por período e sacado, com total; demonstrativo, NF e boleto em cada linha; vencidas destacadas |
| Notas de exportação | exportador, despachante, armador, operador logístico | o mesmo, por navio, viagem, draft e ordem de serviço |
| Notas do armador | armador | inclui as **pré-faturas**, que o armador aprova ou contesta (contestar pede motivo) |
| Fatura Fácil | todos os acima | os documentos emitidos (boleto, demonstrativos, NF em PDF e XML, minuta, OS, CT-e…) por tipo, emissão, vencimento e "só não baixadas" |
| Simulação de armazenagem | importador, despachante (e a equipe) | estimativa pela tabela do terminal: busca CIF, contêineres e entrada do documento aduaneiro do cliente; câmbio informado por quem simula; guarda os cálculos realizados |
| Base financeira | equipe (`finance.manage`) | recebe a carga do billing, mostra os erros por linha, anexa arquivos a uma nota e baixa as respostas às pré-faturas em CSV |
| Tabela de armazenagem | equipe | períodos (dias, % do CIF, mínimo por contêiner 20'/40'), serviços cobrados uma vez e vigência; uma tabela ativa por terminal e regime em cada data |

- **Quem vê o quê:** só as notas cujo **sacado** é uma empresa da pessoa (o despachante vê também as dos clientes que o autorizaram). "Considerar a raiz do CNPJ" inclui as filiais das próprias empresas.
- **Carga do billing:** CSV separado por `;` com cabeçalho, ou JSON (lista de objetos), com as colunas `id_billing;area;situacao;numero_nf;serie;nfe;emissao;vencimento;pagamento;valor;moeda;cnpj_sacado;nome_sacado;tipo_doc;numero_doc;bl;booking;navio;viagem;draft;ordem_servico;po;servico;referencia;conteineres;terminal`. A chave é `id_billing`: a mesma nota chegando de novo é atualizada (por exemplo, quando é paga). Datas em `2026-12-09` ou `09/12/2026`; valores em `1234.56` ou `1.234,56`; área `importacao`/`exportacao`/`armador`/`outros`; situação `pre_fatura`/`emitida`/`aprovada`/`paga`/`cancelada`.
- **Pela pasta do servidor:** o billing pode gravar em `<EDI_DIR>/<id do cliente>/billing/entrada` (padrão `<STORAGE_DIR>/edi-troca/...`; o caminho aparece na tela), por SFTP, por exemplo. O Docka lê a cada `EDI_POLL_SECONDS` (ou em **Ler a pasta agora**): primeiro os `.csv`/`.json`, depois os arquivos com o nome `<id_billing>__<tipo>.pdf` (ex.: `2026-000123__boleto.pdf`; também `.xml`, `.xlsx`, `.xls`, imagens). Os lidos vão para `entrada/processados`.
- **Simulação:** em cada período cobra o maior entre o percentual sobre o CIF (em reais, pelo câmbio informado) e o mínimo por contêiner; depois do último período, ele se repete; os dias contam a entrada e a saída. É uma estimativa sem impostos: o valor oficial é o da nota. O Docka não busca a cotação do dólar.
- Demonstração: tabelas de importação e exportação do STS01 com valores de exemplo; cerca de 40 notas de Importadora Atlântica, Metalúrgica Litoral, Santos Despachos, Café Planalto e Linha Azul (pagas, a vencer, uma vencida e pré-faturas). Os arquivos da demonstração são PDFs gerados na hora e marcados como DEMONSTRAÇÃO.

### Ro-Ro / Terminal de Veículos (menu Ro-Ro)

Operação de veículos por chassi (VIN), por fases. **R0 · Fundação** (migração `030_roro_fundacao.sql`):

- **Veículos:** cada unidade tem um registro mestre pelo VIN, com validação ISO 3779 (17 caracteres sem I/O/Q e dígito verificador). O fabricante vem do WMI (3 primeiros caracteres; tabela `vin_wmi`). Carga sem VIN usa um identificador provisório (ex.: `MAQ-2026-0001`).
- **Exigência do dígito verificador:** fica em `facilities.settings.roro.requireCheckDigit` (padrão: exigir). Desligue em terminais que recebem VIN fora do padrão.
- **Tipos de unidade e CEU:** Car, Van, Truck, Bus, MAFI, Static e High & Heavy. O CEU é calculado pela área frente ao RT43 (4,125 × 1,55 m) ou, sem dimensões, pelo padrão do tipo.
- **Aviso e alteração:** o veículo entra como *Avisado* e pode ser alterado ou cancelado com motivo. Ao cancelar, os bloqueios preventivos são liberados e o mesmo VIN pode ser avisado de novo. Depois que chega, só mudam placa, cor, chave e free days.
- **Histórico imutável (`vehicle_events`):** cada aviso, recebimento, estacionamento, movimentação, bloqueio e liberação é um evento novo. A tabela não aceita UPDATE nem DELETE.
- **Pátio:** Parque › Zona › Bloco › Faixa (com fila e coluna). Cada faixa tem capacidade em **CEU** e em **metros lineares**; cada veículo ocupa o próprio comprimento mais a folga entre para-choques (`settings.roro.bumperGapM`, padrão 0,5 m). O sistema recusa a alocação que estoure qualquer um dos dois. Faixas bloqueadas ou em manutenção não recebem veículos. As faixas são coloridas por POD.
- **Bloqueios por VIN:** aduaneiro, avaria, armador, financeiro e polícia, cada um com a sua permissão (`roro.hold.*`). A liberação aduaneira exige o documento de desembaraço (DI, DUIMP, DUE…).
- **Perfis:** Supervisor Ro-Ro (`roro_supervisor`) e Conferente Ro-Ro (`roro_clerk`, sem bloqueios nem estrutura do pátio).
- **Demonstração (terminal STS03 · Terminal de Veículos Santos):**
  - usuários `roro@docka.dev` (supervisor) e `conferente@docka.dev`, senha `Docka@2026!`;
  - exportação da AUTO ESTRELA 031S (54 VW no pátio, 16 avisados e 2 máquinas sem VIN);
  - importação da GRAND MERIDIAN 118N (40 BYD; 25 com bloqueio aduaneiro e 3 sem posição);
  - pátio com 25 faixas, uma delas bloqueada.
**R1 · Manifestos** (migração `031_roro_manifestos.sql`, menu Ro-Ro › Manifestos):

- **Manifesto:** um por escala e direção (importação, exportação ou transbordo), com referência automática (ex.: `AUES031S-E`). O consignatário, o embarcador e os free days do manifesto valem para as linhas que vierem sem eles.
- **Arquivo:**
  - CSV (`;` ou `,`, UTF-8 ou ANSI) ou Excel `.xlsx`, com cabeçalho em português (layout A) ou inglês (layout B), em qualquer ordem;
  - colunas desconhecidas são ignoradas e listadas;
  - há um modelo para baixar na tela;
  - até 5.000 veículos por arquivo.
- **Simulação (dry-run):** cada linha é validada antes de gravar:
  - VIN e dígito verificador, tipo de unidade, portos UN/LOCODE, CNPJ do consignatário ou embarcador cadastrado e faixa planejada existente;
  - VIN repetido no arquivo ou em aberto em outro manifesto.

  O resultado mostra o que será criado, alterado ou mantido, com o erro de cada linha. Nada é gravado até confirmar. Com erros, dá para importar só as linhas válidas.
- **Correção:** reenviar o arquivo altera os veículos que ainda não chegaram. Coluna ausente não apaga dado já avisado; depois da chegada, só placa, cor, chave e free days mudam.
- **Fechamento:** o que não chegou vira *short-shipped* e não entra no pátio até alguém aceitar o recebimento tardio. Também dá para cancelar em lote, com motivo. O manifesto pode ser reaberto.
- **Saídas:** planilha Excel do manifesto (veículos e resumo) e relatório de viagem em PDF.
- **Não importa PDF nem imagem** (exigiria OCR) **nem o `.xls` antigo**: a tela orienta a salvar como `.xlsx` ou `.csv`. Planilha e PDF são gerados pelo próprio Docka, sem bibliotecas novas.
- **Permissão:** `roro.manifest` (supervisor Ro-Ro, supervisor e admin); o conferente só consulta.
- **Demonstração:** manifesto `AUES031S-E` aberto, com 16 veículos aguardando (bom para testar o fechamento), e `GRME118N-I` fechado.

**R2 · Navio e rampa** (migração `032_roro_rampa.sql`, menu Ro-Ro › Navio e rampa e › Conferência):

- **Operação de rampa:** uma descarga e um embarque abertos por escala, com rampa de popa ou lateral, berço e gangues (código, encarregado e motoristas). Só fecha quando todas as exceções foram revisadas.
- **Conferência (celular do conferente):**
  - lê o código de barras/QR pela câmera, ou aceita o VIN inteiro, os últimos dígitos (cauda) ou o PIN do manifesto (coluna `PIN`);
  - se a cauda bate em mais de um veículo, mostra os candidatos para escolher;
  - a mesma unidade conta uma vez por operação, mesmo com duas leituras ao mesmo tempo;
  - "Avaria na rampa" já cria o bloqueio de avaria.
- **Descarga só verifica o manifesto.** Viram exceção, fora da contagem até o supervisor aceitar ou recusar:
  - **porto errado** (POD ou VIA diferente do porto do terminal, `settings.roro.port`);
  - **fora do manifesto** (VIN conhecido em outra escala, ou cauda sem correspondência);
  - **unidade extra** (VIN desconhecido; ao aceitar, o aviso é criado no manifesto de importação).
- **Embarque:**
  - só sai quem está no pátio e sem bloqueio ativo (o motivo aparece na leitura);
  - o veículo pode ser posicionado no convés já na leitura ou depois.
- **Plano de convés:** grade por deck e porão.
  - O supervisor monta o modelo do navio (decks com altura livre e faixas com comprimento, CEU e peso máximos) e pode interditar faixas.
  - Posicionar recusa faixa interditada, veículo mais alto que o deck, CEU, comprimento (com a folga entre para-choques) e peso acima do limite.
  - Sem faixa cadastrada, vale deck e porão por texto.
  - Mostra a ocupação por porão e o centro de gravidade vertical aproximado.
- **MAFI / roll-trailer:** até 4 níveis por trailer, um veículo por nível. Para MAFI, Static e High & Heavy há o plano de peação (texto e arquivo PDF ou imagem).
- **Saídas:**
  - plano de estiva em PDF e CSV;
  - recibo de chaves da descarga e relatório da operação em PDF;
  - modo TV com o andamento agregado (sem VIN nem nomes). O modo TV abre dentro do Docka, com login.
- **Permissões:**
  - `roro.tally`: conferir e posicionar (conferente Ro-Ro);
  - `roro.ramp.supervise`: abrir e fechar operação, revisar exceções e montar o modelo do navio (supervisor Ro-Ro, supervisor e admin).
- **Limites desta fase:**
  - só online (sem modo offline);
  - a câmera usa o leitor nativo do navegador (`BarcodeDetector`: Chrome ou Android, com HTTPS); nos outros, digite ou use um leitor que funcione como teclado;
  - leitura feita não se desfaz (a exceção é o caminho para corrigir);
  - não há RFID/UWB/GPS nem troca de BAPLIE/EDI com o navio.
- **Demonstração:**
  - descarga da GRAND MERIDIAN já fechada (40 conferidos, uma unidade extra recusada);
  - os 70 VW da AUTO ESTRELA têm PIN de leitura (`3000001` a `3000070`);
  - os dois navios têm 6 decks, porões H1–H3 e 144 faixas (a `3-H2-01` interditada);
  - um MAFI com plano de peação.

**R3 · Pátio, chaves e ocorrências** (migração `033_roro_patio_chaves.sql`; menu Ro-Ro › Pátio, Movimentação, Chaves e Ocorrências):

- **Localizar no pátio** (topo da tela Pátio):
  - busca por VIN, últimos dígitos, PIN ou placa, filtrando por parque, zona ou bloco e por POD;
  - contagem por situação: *alocados*, *chegou sem posição*, *célula duplicada*, *com ocorrência* e *pronto para embarque* (exportação no pátio, com escala, sem bloqueio, sem ocorrência e sem posição disputada);
  - cada linha mostra posição, ocorrências, bloqueios, onde está a chave e o link do GPS da última alocação.
- **Mapa:** as faixas de cada bloco aparecem em filas × colunas (pelos rótulos R1…Rn e C1…Cn), com ocorrências e posições duplicadas destacadas.
- **Movimentação (celular do operador de pátio):**
  - lê o veículo (câmera, VIN, últimos dígitos, PIN ou placa), escolhe a faixa e, se quiser, a posição na faixa;
  - grava o motorista e, com permissão do celular, a localização (GPS);
  - cada movimentação é um evento novo no histórico, com a posição anterior;
  - dois registros na mesma posição viram **célula duplicada**: o sistema avisa e destaca, mas não impede (o pátio real manda).
- **Chaves:**
  - claviculários com ganchos numerados (o supervisor cria e ajusta; não diminui abaixo do gancho ocupado nem desativa com chaves dentro);
  - guardar (sem gancho informado, vai para o próximo livre), devolver, trocar de gancho, marcar como extraviada;
  - entrega em lote (motorista, oficina, cegonha, navio ou outro) com **recibo em PDF** para assinatura. A cegonha só leva a chave de veículo sem bloqueio;
  - cada passo vira evento no histórico do veículo; o recibo emitido não muda.
- **Ocorrências:** não liga, pneu furado, sem chave, avariado e outros.
  - Uma aberta de cada tipo por veículo; resolver exige dizer o que foi feito.
  - Chave extraviada abre "sem chave" sozinha; guardar a chave fecha.
  - Ficam separadas das exceções do manifesto. Aparecem na busca do pátio, no painel da operação de rampa, como aviso na conferência (sem bloquear) e no relatório de viagem do manifesto.
- **Permissões:** `roro.keys` (custódia das chaves: conferente Ro-Ro, supervisores e admin). Movimentar e registrar ocorrência usam `roro.edit`; claviculários, `roro.yard`.
- **Limites desta fase:** GPS só pelo navegador do celular (HTTPS); sem RFID, UWB ou leitores fixos de pátio; sem assinatura eletrônica no recibo (é impresso para assinar).
- **Demonstração:**
  - claviculários CLAV-1 (exportação), CLAV-2 (importação) e CLAV-3 (reserva);
  - uma célula duplicada na faixa EXP-A1-02;
  - ocorrências abertas (não liga, pneu furado, avariado, sem chave) e uma resolvida;
  - a chave de um BYD está com a oficina (recibo `CH-DEMO-0001`).

**R4 · Vistoria e avarias (PDI)** (migração `034_roro_vistoria.sql`; menu Ro-Ro › Vistorias e › Avarias):

- **Modelos de vistoria** por montadora e momento (descarga, pátio, PDI, entrada, saída, embarque):
  - itens do tipo OK/avaria, contagem, número, escolha, texto e sim/não;
  - item condicional ("só aparece quando…");
  - o modelo padrão do sistema traz o checklist da especificação (painéis, vidros, pneus, interior, chaves, hodômetro, marcas de embarque); o terminal copia e ajusta.
- **Vistoria por VIN** (feita no celular):
  - escolhe sozinha o modelo da montadora para o momento; retoma o rascunho se já houver;
  - avarias no formato **área · tipo · gravidade**, com tamanho em cm (a gravidade é sugerida pelo tamanho), observação e até 8 fotos por avaria. As fotos são reduzidas no celular para JPEG de até 1600 px;
  - assinatura do vistoriador (obrigatória) e do motorista (com nome), no próprio celular;
  - para enviar: todas as respostas visíveis, avaria registrada para cada item marcado "avaria" e assinatura;
  - ao enviar com avaria, aplica o **bloqueio de avaria** no veículo; a contagem de chaves atualiza o cadastro.
- **Revisão:** o supervisor aprova o laudo ou devolve para correção (com observação). O vistoriador corrige e reenvia.
- **Laudo em PDF:** contexto, checklist, avarias com as fotos, assinaturas e bloqueio aplicado.
- **Indicadores:** vistorias, % com avaria, avarias por montadora, áreas e tipos mais comuns, casos em aberto. As respostas ficam gravadas como dados (por veículo, escala e montadora).
- **Casos de avaria:** abertos a partir das avarias da vistoria (cada avaria em um caso aberto só), com reparo e peças usadas; aberto → em reparo → encerrado. Ao encerrar, quem tem a permissão de bloqueio de avaria pode liberar o bloqueio, desde que o veículo não tenha outro caso aberto.
- **Códigos de avaria:** lista base no formato AIAG/ECG. **Não é a tabela oficial:** confira com a montadora; o terminal ajusta rótulos, acrescenta e desativa códigos.
- **Permissões:**
  - `roro.inspect`: fazer vistorias;
  - `roro.review`: aprovar vistorias, manter modelos e códigos;
  - `roro.repair`: casos de avaria.
  Perfil novo **Vistoriador PDI** (`roro_surveyor`): consulta, vistorias, casos e bloqueio de avaria.
- **Limites desta fase:**
  - só online (sem rascunho offline no celular);
  - fotos em outro formato que não JPEG ficam fora do PDF (aparecem no Docka);
  - o laudo ainda não é consultado pelos perfis externos (consignatário, despachante): fica para quando o portal externo for reaberto;
  - peças do reparo são só registro (sem baixa de estoque).
- **Demonstração:**
  - vistoriadora `vistoria@docka.dev` (senha padrão);
  - 9 vistorias de descarga da GRAND MERIDIAN, uma com 3 avarias aguardando revisão;
  - caso `AV-DEMO-0001` em reparo;
  - um PDI em rascunho num VW da AUTO ESTRELA.

**R5 · Painel de bloqueios** (sem migração nova; menu Ro-Ro › Bloqueios):

- **Resumo por tipo** (aduaneiro, avaria, armador, financeiro, polícia): ativos, o mais antigo e o que entrou e saiu hoje. Clicar no tipo filtra a lista.
- **Lista por VIN:** BL/booking, veículo, navio, tipo, motivo, quem aplicou e há quanto tempo; liberados com quem liberou, documento e justificativa. Filtros por situação, navio/viagem, fluxo e busca por últimos dígitos, BL ou número do documento. Exporta Excel e CSV.
- **Aplicar em lote:** cola VINs, últimos dígitos (6 ou mais) ou BLs; o sistema confere a lista (mostra o que achou e o que não achou) e aplica o tipo escolhido com o motivo.
- **Liberar em lote:** com o documento comprobatório (DI, DSI, DTA, DUIMP, DUE, PCI) ou uma justificativa. O aduaneiro continua exigindo o número do documento.
- **Cada item é conferido sozinho:** o que falha (já tem o bloqueio, sem permissão para o tipo, aduaneiro sem documento) aparece na lista de falhas e não desfaz os outros.
- **Permissões:** aplicar exige a permissão do tipo (`roro.hold.customs`, `roro.hold.damage`, `roro.hold.line`, `roro.hold.payment`, `roro.hold.police`); liberar em lote só libera os tipos que o usuário pode. Quem só tem `roro.view` consulta.
- **Aduaneiro automático:** veículo de importação descarregado na rampa sem desembaraço recebe o bloqueio aduaneiro sozinho ("Aguardando desembaraço aduaneiro"). Desliga por terminal em `settings.roro.autoCustomsHold = false`.
- **Limite desta fase:** a solicitação de liberação pelo despachante e a consulta de pendências pelo importador/exportador ficam para quando o portal externo for reaberto.

**R6 · Gate da cegonha** (migração `035_roro_gate.sql`; menu Ro-Ro › Cegonhas):

- **Agendamento no SAV:** no terminal de veículos, as operações "Veículos – carga" (retirada de importação) e "Veículos – descarga" (entrega de exportação) pedem a lista de VINs da cegonha (VIN completo ou os últimos dígitos; até 12 por cegonha, muda em `settings.roro.carrierMaxVins`). A transportadora agenda pela mesma tela, só para ela.
- **Conferência de cada VIN no agendamento:** existe no terminal, fluxo certo (importação sai, exportação entra), situação certa (no pátio para retirar, avisado para entregar), sem bloqueio ativo e fora de outro agendamento. O detalhe do agendamento mostra os VINs e o handover.
- **Gate:** entrada e saída continuam na tela Gate. A saída fica presa enquanto houver VIN sem conferência ou faltar o handover; na saída da retirada os veículos viram "Entregue".
- **Mesa da cegonha:** cegonhas do dia, leitura pelo final do VIN, conferência OK / com avaria / recusado (avaria e recusa pedem descrição). Na retirada o veículo passa a "Na cegonha"; na entrega entra no pátio, e a avaria vira bloqueio de avaria.
- **Handover:** assinatura do motorista na tela; na retirada as chaves saem num recibo para a transportadora. Termo de handover em PDF.
- **Transit Pass:** 4 por folha A4, com QR por VIN (`DOCKA-TP:<agendamento>:<VIN>`), impresso pelo navegador.
- **Permissão:** `roro.gate` (supervisor Ro-Ro e conferente). O supervisor Ro-Ro passa a agendar e os dois operam o gate.
- **Dados de demonstração:** gate de veículos no STS03, janelas de cegonha todos os dias das 06h às 22h, três BYD desembaraçados e duas cegonhas da Rodolog Sul no dia (uma retirada, uma entrega). `cegonha@docka.dev` (Rodolog Sul, STS03) agenda as cegonhas da transportadora.

**R7 · Serviços EPC/VPC, lavagem e BMSB** (migração `036_roro_servicos.sql`; menu Ro-Ro › Serviços, BMSB, Apoio e equipe):

- **Ordem de serviço por VIN**, aberta pelo terminal em nome do cliente (o exportador ou importador do veículo, ou outro escolhido), com a referência do cliente e o prazo. Uma ordem aberta de cada tipo por veículo.
- **EPC / VPC:** sequência de serviços (preservação / Fluid Film, customização, acessorização, homologação, abastecimento, troca de pneus, recarga EV). A equipe executa uma etapa por vez, na ordem: iniciar e concluir, com quem e quando. A última etapa conclui a ordem.
- **Lavagem (Clean Cargo Policy):** veículo leve ou alta pressão. Fora da norma do destino, a ordem fica "aguarda o cliente" e os usuários da empresa do cliente recebem aviso no sininho e por e-mail (com SMTP configurado). O terminal registra quem autorizou ou recusou e por onde; só então a lavagem começa.
- **BMSB (Austrália e Nova Zelândia):** painel com os veículos de exportação para esses destinos, o navio e o ETD, e a situação de cada um: sem tratamento, vencido, vence antes do navio, em tratamento, aguarda liberação, liberado, dispensado. Ordens em lote. Método por tipo de unidade (calor para carros, fumigação para MAFI, estáticos e máquinas grandes) e regulamento pelo país do POD.
  - **Prazo:** conta a partir do fim do tratamento (120 h).
  - **Trava na rampa:** na temporada, o veículo só embarca com o tratamento concluído, a liberação fitossanitária e dentro do prazo; o supervisor pode dispensar com justificativa (fica no histórico).
  - **Configuração por terminal** em `settings.roro.bmsb` (`countries`, `seasonStart`, `seasonEnd`, `windowHours`; padrão AU/NZ, 01/09 a 30/04, 120 h).
- **Liberação fitossanitária:** pelo perfil interno "Fiscal fitossanitário" (MAPA), com o número do certificado. Não há integração com sistema do MAPA.
- **Inventário de apoio:** boosters de partida e ferramentas (retirada com quem fica, devolução, manutenção) e consumíveis (entrada, saída, saldo mínimo).
- **Habilitações da equipe:** competência (rampa, pátio, empilhadeira, elétricos, fumigação, vistoriador PDI, peação), número e validade; vencidas e vencendo em 30 dias destacadas. É acompanhamento: a habilitação não trava a rampa.
- **Permissões:** `roro.services` (abrir, autorizar, cancelar, dispensar), `roro.execute` (executar etapas, retirar e devolver booster), `roro.phyto` (liberação fitossanitária), `roro.assets` (inventário e habilitações). Perfis novos: "Operador de pátio / VPC" e "Fiscal fitossanitário".
- **Dados de demonstração:** `vpc@docka.dev` (operador de pátio / VPC) e `fitossanitario@docka.dev` (fiscal); seis exportações para Melbourne e Auckland com o BMSB em situações diferentes (prazos refeitos a cada carga do seed), duas ordens EPC, duas lavagens (uma esperando o cliente), inventário com item abaixo do mínimo e habilitações vencida e vencendo.

**R8 · Rastreamento e apuração para o faturamento** (migração `037_roro_faturamento.sql`; menu Ro-Ro › Rastreamento e Apuração):

- **Track VIN:** busca por VIN (ou os últimos dígitos), BL/booking ou escala, inclusive veículos que já saíram. Mostra navio e rota, situação e posição, bloqueios, a última vistoria/PDI, a cegonha, os serviços e em que fechamento o chassi entrou; abre a ficha com a linha do tempo. Por enquanto só para a equipe interna (o portal externo segue congelado).
- **Apuração por lote** (fluxo + BL/booking + escala + sacado, que é o importador na importação e o exportador na exportação). O Docka apura só quantidades: handling de descarga e de embarque (pelos eventos), vehicle-days excedentes aos free days, serviços executados (cada etapa EPC/VPC, lavagem, BMSB) e PDI aprovado. Tarifa, impostos e a nota ficam no billing.
- **Vehicle-days:** dias corridos, contando o dia da chegada e o da saída (ou a data da apuração). O excedente começa no dia seguinte ao último free day. Veículo ainda no pátio pode ser apurado de novo depois: entra só o que passou desde o último fechamento.
- **Fechamento:** grava cada quantidade ligada ao chassi e à origem; o mesmo handling, serviço ou PDI não entra em dois fechamentos. Cancelar (antes de faturado) devolve as quantidades. Documentos com os nomes do Fatura Fácil: RESUMO TERMINAL DE VEÍCULOS, DESCRITIVO CHASSIS e DESCRITIVO CHASSIS EXTRAORDINÁRIO, em PDF e planilha.
- **Entrega ao billing:**
  - **Arquivo:** cada fechamento grava `<numero>.json` em `<EDI_DIR>/<cliente>/billing/saida` (ao lado da pasta de entrada que o billing já usa).
  - **API:** `GET /api/billing-api/roro/closures` (fechamentos prontos; `?status=all` e `?since=` opcionais), `GET /api/billing-api/roro/closures/<id>` e `POST /api/billing-api/roro/closures/<id>/ack` com `{"billingRef": "NF-…"}`. Repetir a mesma confirmação não muda nada; fechamento faturado não pode ser cancelado.
  - **Chave de acesso** (cabeçalho `Authorization: Bearer <chave>`), criada no servidor e mostrada uma única vez; o banco guarda só o hash:
    ```
    docker compose -f deploy/docker-compose.yml run --rm setup node deploy/token-billing.mjs criar "Billing" --cliente "<nome do cliente>" --dias 365
    docker compose -f deploy/docker-compose.yml run --rm setup node deploy/token-billing.mjs listar
    docker compose -f deploy/docker-compose.yml run --rm setup node deploy/token-billing.mjs revogar <id>
    ```
  - A equipe também pode marcar o fechamento como faturado na tela, com o número da nota.
- **Permissão:** `roro.billing` (administrador, supervisor e supervisor Ro-Ro).
- **Dados de demonstração:** lote GRME117-BL7, com 6 BYD descarregados há 16 dias e 10 free days; 3 já retirados (as datas são refeitas a cada carga do seed enquanto o lote não for fechado). A tela ADE02 - Veículos da RFB fica com as demais telas da RFB.

### Armador, operador logístico e TRA (menu Consultas)

Fase 5 do escopo (migração `029_outros_perfis.sql`). As telas aparecem no menu Consultas conforme o perfil da empresa. Os perfis da Receita Federal ficaram fora desta fase.

| Perfil | Tela | O que faz |
|---|---|---|
| Armador | Navios e recebimento | escalas com ETA, chegada, atracação, início da operação, saída, embarque e descarga previstos e viagens joint (também para o operador logístico) |
| Armador | Viagens joint (`line.ops`) | cadastra o número da sua viagem em navio operado por outro armador; não aceita o próprio navio, navio que já saiu nem repetir |
| Armador | Desbloqueio de frete (`line.ops`) | lista os bloqueios do armador nos seus contêineres e libera (com observação); grava quem e quando liberou. Bloqueios da Receita e de outros órgãos continuam |
| Armador | Aguardando transferência, Embarque e descarga, Relatório de avarias, Performance de navios, Bookings processados (EDI), Liberações de vazios | consultas dos seus contêineres, escalas e mensagens |
| Operador logístico | Viagens ferroviárias (`rail.portal`) | ferrovia, carregamento ou descarga, data e quantidades previstas; a viagem entra como **trem planejado** na Ferrovia do terminal e pode ser cancelada enquanto planejada |
| Operador logístico | Agendamento ferroviário (`rail.portal`) | contêineres de cada viagem (até 100 por envio) com booking conferido, ISO, tara, cheio/vazio, vagão, OS e CNPJ/CPF de faturamento; erros por linha |
| Operador logístico | Planejamento ferroviário, Vazios para exportação | consultas dos seus agendamentos e bookings |
| TRA | CE Mercante / DTA do TRA | documentos de trânsito com destino ao recinto e a situação de cada um |
| TRA | Conferentes (`tra.inspectors`) | CPF, nome, registro funcional, órgão emissor e validade; mostra os vencidos e os que vencem em 30 dias. A equipe do terminal vê os conferentes de todos os TRAs |

- **Solicitações novas:** roll over (entre navios, transbordo ou troca de porto) para o armador; vistoria complementar (com data marcada pelo terminal) e enquadramento de escâner para o TRA.
- O destino de um DTA ao TRA é o campo *TRA de destino* do documento aduaneiro.
- Ficaram de fora por falta de dados no escopo ou por depender do Siscomex: IDFA, oficina avançada de reparos, relação de veículos de missão casada e SAV para o TRA.
- **Usuários de demonstração:** `tra@docka.dev` (TRA Alemoa) e `operador@docka.dev` (Intermodal Planalto), senha `Docka@2026!`. A demonstração tem viagens joint da Atlântico Sul nos navios da Linha Azul, um bloqueio de frete ativo e um liberado, as viagens IPL-C01 (com 3 contêineres) e IPL-D01, três conferentes (válido, vencendo e vencido) e quatro DTAs com destino à TRA Alemoa.

### Mercadorias e tabela NCM (Cadastros › Mercadorias · Cadastros › Tabela NCM)

- **Tabela NCM:** a Nomenclatura Comum do Mercosul igual à tabela oficial do Classif (Siscomex), com capítulos, posições, subposições, itens e subitens, vigência e ato legal. É a mesma para todos os clientes do Docka e só muda pela importação. Consulta: `registry.view`; importar: `ncm.import` (perfil admin).
  - **Carregar e atualizar:** no Classif (portalunico.siscomex.gov.br/classif), *Funções avançadas › Gerar tabela NCM*, baixe o **JSON** e use **Importar arquivo**. Também aceita CSV com as colunas Código e Descrição. Excel e PDF não.
  - Arquivo com a tabela completa (5.000 subitens ou mais): o que sumiu dela fica marcado como **vencido** (continua guardado, porque mercadorias antigas apontam para ele). Arquivo parcial só atualiza os códigos que trouxe.
  - Busca por código, com ou sem pontos (`0901.11`), ou por palavras sem acento (`cafe torrado`); navegação por níveis; quantas mercadorias usam cada código; lista das mercadorias com NCM que não existe ou venceu.
- **Mercadorias** (antigo cadastro de produtos): NCM escolhido na tabela oficial (só subitem de 8 dígitos que vale; gravado só com os dígitos), descrição comercial, cliente dono (vazio = qualquer cliente), carga refrigerada com faixa de temperatura, anuências (MAPA, Anvisa, Exército, Ibama, Inmetro, CNEN, Polícia Federal, Ancine) e dados de carga perigosa. Um NCM que venceu não impede editar o resto da mercadoria; só aparece para revisar.
- Enquanto a tabela não é importada, o NCM da mercadoria é conferido só pelo formato (8 dígitos).
- **Novo cadastro simples:** acrescente a descrição em `catalog.ts`, os textos em `catalog_texts.py` e o item no menu (`RegistrySidebar.tsx`).
- **Política de segurança** (Acesso e segurança › Política de segurança) tem tela própria:
  - Edita tamanho e regras de senha, histórico, validade, bloqueio por tentativas, duração da sessão e redes permitidas.
  - Não deixa o administrador se trancar fora pela lista de redes.
  - A verificação em duas etapas aparece como "ainda não disponível" e não pode ser ligada, porque isso travaria todos os acessos.

### Painel da operação (menu Painel – página inicial)

Permissão: `dashboard.view`. Período: hoje, últimos 7 ou 30 dias (no fuso do terminal). Atualiza sozinho a cada minuto.

- **Indicadores:** no terminal agora (e quantos no pré-gate), agendados e confirmados, atendidos (% do previsto), tempo médio no terminal × meta (padrão 45 min), no-show (× período anterior do mesmo tamanho), ocupação das janelas e janelas lotadas.
- **Chegadas:** por hora (hoje) ou por dia (7/30 dias): agendado × chegou ao pré-gate, com a capacidade das janelas tracejada. Passar o mouse mostra os números; "Ver como tabela" mostra o mesmo em tabela.
- **Agendamentos do período** por situação (concluídos, no terminal, a caminho, confirmados, aguarda liberação, no-show, cancelados).
- **Caminhões no terminal agora**, com o tempo de permanência (verde até 60 min, laranja até o limite de alerta, vermelho acima) e o filtro "só acima de 90 min".
- **Alertas** (clicáveis, levam à tela certa): caminhões acima do limite de permanência (padrão 120 min), pista fora de operação, caminhões há mais de 30 min no pré-gate, agendamentos aguardando liberação (por tipo de bloqueio), janelas lotadas à frente, cutoff de navio nas próximas 6 h, restrições ativas e recusas no gate.
- **Gates:** cada pista com as passagens do dia e a última; pré-gate com a fila e a espera média.
- **Integrações:** os conectores cadastrados (TOS, WMS, EDI) com a última comunicação, e a fila de avisos (app/WhatsApp).
- **Pontualidade das transportadoras:** quem chegou ao pré-gate dentro da tolerância da janela (no-show conta como atraso).
- Metas por terminal em `facilities.settings` → `{"gate": {"turnTargetMin": 45, "dwellAlertMin": 120}}`.
- **Seed de exemplo:** rodar `scripts/dev-seed.sql` num dia novo "atualiza o hoje" (fecha as visitas de exemplo de dias anteriores e põe os agendamentos de exemplo de hoje na situação da hora atual).

### Navios e bookings (menu Navios e bookings)

Permissões: `bookings.view` para ver, `bookings.manage` para lançar e alterar bookings.

- **Navios** com recebimento de exportação: recebidos × booking, barra de progresso e o prazo (abre em…, deadline em N h – em destaque nas últimas 24 h –, recebimento encerrado). Começa pelo navio com recebimento aberto e mais carga.
- **Recebido** = contêiner do booking que já passou pela entrada do gate. **Agendado** = agendamento ativo (solicitado, aguarda liberação, confirmado, a caminho ou no pré-gate) que ainda não entrou. O item do agendamento casa com o booking pelo número (e pelo armador, quando informado).
- **Indicadores:** em booking (unidades, TEU, nº de bookings), recebidos (% e TEU), faltam (TEU), já agendados, sem agendamento (faltam e não têm janela) e acima do booking.
- **Porto de descarga × tipo** (20DC, 40DC, 40HC, 45HC, 20RF, 40RF, OT, TK, FR): recebidos / booking por célula; clicar numa linha filtra os bookings. Excedente aparece em laranja.
- **Bookings:** situação (completo, parcial, sem entrada, excedente, cancelado, encerrado), filtro "só com pendência" e **Exportar planilha** (CSV com `;`, abre no Excel).
- **Booking:** detalhe com os itens e os contêineres (recebidos e agendados); lançar, editar, **rolar para outro navio**, "aceitar após o deadline", encerrar, cancelar e reabrir. Número repetido para o mesmo armador é recusado.
- **EDI:** o quadro mostra as últimas mensagens COPARN do navio, lidas na tela **Integrações**. Sem nenhuma, ele diz isso (os bookings do seed são manuais).

### Pátio de veículos (menu Veículos)

Permissão: `vehicles.operate`. O seed monta no STS01 as rampas R1–R6 (cegonhas; R6 em manutenção) e P1–P2 (pranchas), a **Área A** (12 filas de 40 vagas, cada uma reservada a um navio e destino, de importação ou de avarias) e a **Área B** (20 posições de pesados com limite de comprimento e peso).

- **Cegonha de descarga (exportação):** agendar com placa, transportadora, navio, fila e os chassis (VIN validado, até 12) → registrar chegada → alocar rampa livre → **ler próximo chassi** (o veículo entra na fila; pesados vão para uma posição da Área B que comporte) → **registrar avaria** (o veículo vai retido para a fila de avarias) → concluir e liberar saída.
- **Cegonha de carga (retirada de importação):** escolhe veículos de importação do pátio; chassi sem liberação aduaneira bloqueia a cegonha; os lidos saem do pátio.
- Um chassi não entra em duas cegonhas ao mesmo tempo; **Buscar chassi** mostra onde ele está. Rampas podem ser bloqueadas para manutenção (com motivo).

### Granéis líquidos (menu Granéis líquidos)

Permissão: `liquid.operate`. O seed monta 6 baias, cada uma com um skid de medição dedicado a um produto e ligado ao seu tanque (SK-03 bloqueado: sensor de aterramento), e 8 tanques (TQ-08 em limpeza).

- **Fluxo do caminhão-tanque:** cadastrar (placas, produto, compartimentos) → registrar chegada → **check-list** (MOPP, EPI, extintores, lacres e pesagem inicial) → chamar para uma baia livre com skid do mesmo produto e operação → **conectar e iniciar** → registrar medições → **encerrar** (o volume entra ou sai do tanque) → **pesagem final** → saída.
- **Bloqueios:** CIPP do tanque vencido ou ausente (quando a carreta está cadastrada em Cadastros › Veículos) ou bloqueio manual.
- **Tanques:** volume = última medição + o que entrou e saiu pelos skids depois dela; nível alto/baixo; **nova medição** manual (volume, temperatura, massa específica) passa a ser a base.
- Os intertravamentos de segurança são do sistema de automação do terminal; o Docka registra a conferência do operador. A "parada de emergência" do protótipo não foi feita: ela pertence à automação, não ao Docka.

### App do motorista (`/motorista`, web app para celular)

Permissão: `driver.app` (perfil Motorista, criado sozinho no primeiro acesso). Funciona no navegador do celular e pode ser instalado na tela inicial (manifest + service worker).

- **Entrada:** CPF (ou documento estrangeiro) → código de 6 dígitos por SMS (vale 5 min, 5 tentativas, no máximo 3 códigos a cada 15 min). A resposta é a mesma para documento desconhecido. Sem provedor de SMS contratado, a mensagem fica **retida** na Caixa de saída; `DRIVER_CODE_ON_SCREEN=true` mostra o código na tela (demonstração). A sessão dura 30 dias.
- **Viagens:** as de hoje e dos próximos 7 dias, com o **QR Code** (`DOCKA:…`, o mesmo que o pré-gate lê; tela cheia para mostrar ao operador), terminal com "Como chegar", placa e carga.
- **Estou a caminho:** o agendamento passa a "a caminho". **Cheguei:** entra na fila do pré-gate (de 4 h antes até 2 h depois da janela). Pede a localização: dentro da cerca do pré-gate (`geofences`) a chegada fica como "geofence"; fora ou sem permissão, como "app". Guarda só a distância, não a posição.
- **Gate:** a fila mostra 📱 para quem usa o app e o operador pode **chamar pelo app** para a pista; o app mostra "Siga para o Gate…" e o celular recebe a notificação. Entrada liberada mostra o destino; recusa e cancelamento mostram o motivo.
- **Avisos** (chamada, entrada, recusa, cancelamento, remarcação) e **notificações no celular** por Web Push (Android/Chrome; iPhone com o app na tela inicial, iOS 16.4+). As chaves VAPID são geradas pela API e ficam em `server_keys`.
- **Perfil:** dados, validade da CNH, situação do cadastro, envio de foto da CNH/documento/MOPP pela câmera (fica para o terminal conferir), idioma e sair.

### Notificações e autoatendimento

- **Sininho (todas as telas):** avisos da pessoa logada, com contador de não lidos; clicar abre o agendamento. A transportadora recebe agendamento confirmado, remarcado e cancelado, entrada e recusa no gate e avisos de janela; a equipe do terminal que aprova motoristas recebe "motorista aguardando aprovação" quando uma transportadora cadastra um pelo portal.
- **E-mail:** cada pessoa escolhe em *menu do usuário › Notificações* quais avisos também quer por e-mail (padrão: cancelado, remarcado, recusa no gate e avisos de janela). Convite, nova senha e acesso bloqueado sempre vão por e-mail.
- **Entrega:** a API processa a fila a cada 5 s (`NOTIFY_INTERVAL_SECONDS`), monta o texto no idioma da pessoa (modelos em `notification_templates`) e envia por SMTP (`SMTP_*`). Sem SMTP o e-mail fica **retido** na Caixa de saída. Falha de envio: até 5 tentativas, com espera crescente. Depois que um e-mail de senha ou convite sai, o banco guarda o texto sem o token do link.
- **Esqueci minha senha (login):** a resposta é sempre a mesma, exista ou não a conta (e o trabalho roda em segundo plano, então nem o tempo de resposta revela). Sai um e-mail por conta ativa com esse e-mail (uma por cliente), no máximo 3 a cada 15 min. O link vale uma vez, 30 min (política do cliente), e um link novo anula o anterior. Criar a senha encerra as sessões abertas da conta.
- **Convite:** o administrador (Cadastros › Usuários) ou a gestora da transportadora (portal) convida; a conta fica sem senha até a pessoa abrir o link (72 h, política do cliente) em `/redefinir-senha` e criar a sua.
- **Portal › Equipe da transportadora:** a gestora (`carrier.users`, perfil *Transportadora – gestor*) convida colegas como gestor ou operador (*Transportadora – operador*: portal e agendamentos, sem gerenciar usuários), reenvia convite, desativa (derruba a sessão na hora) e reativa. Só usuários da própria empresa, com as mesmas instalações dela.
- WhatsApp e SMS: ainda não há provedor contratado. As notificações no celular do motorista são por Web Push (veja App do motorista).

### Demonstração na VPS (Docker)

A pasta `deploy/` sobe o Docka inteiro em contêineres (PostgreSQL, API, web e a renovação diária dos dados de demonstração). Passo a passo em `deploy/LEIA-ME.md`.

### Relatórios (menu Relatórios)

Permissão: `reports.view` (administrador, supervisor e analista de integração). Filtros por instalação e período (hoje, 7 dias, 30 dias, este mês, mês anterior ou datas escolhidas, até 92 dias), sempre no fuso da instalação.

- **Produtividade do gate:** dia a dia, agendados, concluídos, faltas e taxa de falta, cancelados, recusados no gate, pontualidade (chegou ao pré-gate até o fim da janela), espera média (pré-gate → entrada) e tempo médio no terminal (entrada → saída).
- **Transportadoras:** os mesmos indicadores por transportadora.
- **Operações e janelas:** capacidade das janelas, agendados e ocupação por tipo de operação.
- **Ocupação por hora:** capacidade, agendados e entradas reais no gate por hora do dia, com a hora de pico.
- **Pátio de contêineres:** estoque atual por situação, idade média e há mais de 7 dias; entradas, saídas e permanência média no período.
- **Silos e tanques:** recebido, expedido, transferências e ajustes de cada silo e tanque, e os caminhões de grãos, tanque e cegonhas atendidos.
- **Ferrovia:** composições do período com vagões, carga, horas no terminal e avarias.

Cada relatório tem resumo, gráfico (quando faz sentido) e tabela com total. **Exportar CSV (Excel)** gera um arquivo com `;` e vírgula decimal, que o Excel abre direto. **Imprimir / PDF** usa a impressão do navegador (escolha "Salvar como PDF"). O seed cria 30 dias de histórico do gate (agendamentos `AH-…`) para os relatórios terem o que mostrar.

### Portal da transportadora (menu Minha transportadora)

Permissão: `carrier.portal` (perfil `carrier_admin`), para usuários do tipo transportadora ligados a uma empresa em Cadastros › Usuários. Tudo é filtrado na API pela empresa do usuário: uma transportadora nunca vê nem altera dados de outra.

- **Visão do dia:** agendamentos da empresa com a situação no gate (agendado, no pré-gate, no terminal, concluído, não compareceu, recusado), horários de pré-gate, entrada e saída e tempo no terminal; link para o agendamento; indicadores do dia, próximos 7 dias e não comparecimentos em 30 dias.
- **Avisos do terminal:** fechamentos, reduções de capacidade, cota da própria empresa e janelas fechadas nos próximos 3 dias.
- **Para resolver:** motoristas em análise ou reprovados, CNH/MOPP vencendo, certificados de veículos vencidos ou vencendo.
- **Motoristas:** cadastrar (fica "em análise" até o terminal aprovar em Cadastros › Motoristas) e enviar documentos (CNH, MOPP…). Se o CPF ou documento já existir no terminal, o motorista só é ligado à empresa, sem alterar o cadastro do terminal.
- **Veículos e carretas:** cadastrar (a empresa é sempre a do usuário) e enviar certificados (CRLV, CIPP, ANTT…).
- O menu de quem é de transportadora mostra só o portal, Janelas (programação de navios) e Agendamentos.

### Granéis sólidos – grãos (menu Granéis sólidos)

Permissão: `drybulk.operate`. O seed monta no STS01 os tombadores T1–T3 (cada um com sua moega e ligado a um silo de armazenagem; T3 em manutenção), os silos SA-01 a SA-06 (soja, milho, farelo e trigo), os silos de expedição SE-01 e SE-02 (bica telescópica) e as tulhas TU-01 e TU-02 (gravidade), cada um abastecido por um silo de armazenagem.

- **Recebimento:** cadastrar (placa, produto, cliente, NF-e e líquido da nota) → **registrar chegada com o peso bruto** → **laudo de classificação** (umidade, impurezas, avariados) → chamar para um tombador livre cujo silo é do mesmo produto e tem espaço → registrar o tombado → **liberar para a balança de saída** (o peso entra no silo) → registrar a tara e liberar a saída.
- **Classificação:** limites ilustrativos (umidade 14 %, impurezas 1 %, avariados 8 %) com desconto no peso; umidade alta manda para secagem; acima do limite de recusa (18 %, 3 %, 15 %) a carga fica bloqueada. Os limites ficam em `packages/shared/src/drybulk.ts`; ajuste ao padrão oficial e aos contratos.
- **Expedição:** cadastrar (ordem e quantidade) → chegada com a tara → chamar para a bica ou tulha do produto que tenha estoque → registrar a carga → balança de saída (peso bruto).
- **Silos:** estoque = último inventário + entradas e saídas depois dele (tombadores, bicas, tulhas, transferências e vagões); **termometria** (temperatura máxima; ≥ 30 °C pede aeração); **inventário** manual; **encher** silo de expedição ou tulha a partir do silo que o abastece. Tombadores, bicas e tulhas podem ser bloqueados para manutenção.

### Terminal ferroviário (menu Ferrovia)

Permissões: `rail.operate` (operar) e `rail.release` (liberar partida e registrar saída). O seed monta as linhas L1 (contêineres, reach stacker RS-02), L2 (grãos, bica BR-01 ligada ao silo de expedição SE-01), L3 (descarga de vagões-tanque, braço BD-1 ligado ao TQ-05) e L4 (estacionamento e oficina), e as composições do dia: TRM-4521 (partida em formação), TRM-4533 (chegada descarregando etanol), TRM-4540 (chegada prevista) e TRM-4502 (já partiu).

- **Plataformas:** embarcar pelo reach stacker os contêineres programados para a composição (20 pés = 1 TEU, 40/45 = 2), respeitando TEU e peso bruto máximo do vagão; retirar antes do lacre se preciso; **programar contêiner** do pátio para o trem.
- **Hoppers:** carregar pela bica da linha (sai do estoque do silo de expedição), concluir carga parcial, lacrar.
- **Vagões-tanque de chegada:** descarregar pelo braço da linha para o tanque ligado a ele (mesmo produto e com espaço); a chegada toda descarregada pode sair vazia.
- **Avarias:** registrar avaria (vagão bloqueado); vagão avariado sem carga sai da composição para a linha de oficina; vagão solto reparado volta a ficar disponível.
- **Liberação:** só com todos os vagões lacrados e dentro do peso (vagão e trem). Ao liberar, o Docka cria **CT-e por vagão e MDF-e em rascunho**: a emissão na SEFAZ depende de integração com um emissor fiscal, que não existe ainda. Depois, **registrar a saída** do trem tira os vagões das linhas e dá baixa nos contêineres embarcados.
- **Nova composição:** código, sentido, horário, ferrovia, origem/destino, limite de peso e locomotivas; vagões livres das linhas podem ser incluídos.

### Armazém – carga solta e CFS (menu Armazém)

Permissão: `warehouse.operate`. Aparecem as instalações que têm uma área do tipo armazém; o seed cria o **Armazém 1** no STS01, com 8 docas (D1–D5 de caminhão, D6–D8 de contêiner), ruas A–F, câmara fria, área IMO e o **Pátio W** (24 posições reservadas ao armazém).

- **Trabalhos do dia:** **Entrega** (o cliente traz a carga no caminhão), **Retirada** (a carga guardada sai no caminhão), **Ova** e **Desova** (contêiner do pátio W). Entrega e desova criam um lote novo; retirada e ova usam um lote guardado e não deixam passar do saldo (descontando o que já está programado).
- **Docas:** em operação, reservada, livre ou bloqueada (manutenção, com motivo; as reservas dela voltam para "sem doca"). Ova/desova só em doca de contêiner; entrega/retirada só em doca de caminhão; uma doca, um trabalho.
- **Fluxo:** alocar doca livre → iniciar → registrar volumes → concluir e liberar a doca. Concluir mexe no estoque: o lote entra (ou sai) da posição, fica um movimento de estoque, e o contêiner vira "vazio pós-desova" ou "ovado, aguarda embarque".
- **Bloqueios:** bloqueio da Receita (ou outro) no contêiner, lote retido (ex.: armazenagem não paga) ou bloqueio manual com motivo. Bloqueado não inicia.
- **Pátio W:** mapa das posições com a situação de cada contêiner (aguardando desova, na doca, fiscalização, vazio para ova, vazio pós-desova, ovado); clicar mostra o contêiner e o trabalho.
- O gate passa a mandar os caminhões de carga solta e CFS para o armazém.
- **Seed:** num dia novo, os trabalhos de exemplo (T-1101 a T-1111) e os contêineres do pátio W voltam ao estado inicial.

#### Layout 3D do armazém (Armazém › Layout 3D)

Ver: `warehouse.operate` ou `warehouse.layout`. Desenhar e salvar: `warehouse.layout` (o perfil admin já tem).

- **Montar (2D):** planta em metros com grade. Biblioteca: porta-paletes (rua, módulos, níveis, paletes por nível, 1 ou 2 lados), blocado e áreas de chão (recebimento, expedição, picking, quarentena, devolução, pulmão: prefixo, faixas, paletes por faixa, empilhamento), docas de entrada/saída/mistas, corredores, administrativo, recarga, pilares e faixas de segurança. Arrastar, redimensionar, girar (R), duplicar (Ctrl+D), apagar (Del), desfazer/refazer (Ctrl+Z / Ctrl+Y), zoom na roda do mouse. Fluxos (recebimento, armazenagem, reabastecimento, separação, expedição, devolução) são só desenho, com a distância em metros.
- **Salvar e aplicar** grava o desenho e cria a estrutura de verdade:
  - cada posição de porta-paletes vira um endereço `R{rua}-{módulo}{lado}-{nível}-{posição}` (ex.: `R01-03A-2-1`), com capacidade 1 palete;
  - cada faixa de área de chão vira um endereço `{prefixo}{faixa}` (ex.: `RUA-A-01`), com a capacidade em paletes; endereços que já existiam com o mesmo código são ligados ao desenho, não duplicados;
  - cada doca vira (ou atualiza) a doca da instalação com o mesmo código; corredores, administrativo, recarga, pilares e faixas são só desenho;
  - tirar do desenho um endereço **com carga** é recusado (mostra quais); sem carga, os endereços criados pelo desenho ficam inativos;
  - duas pessoas salvando ao mesmo tempo: a segunda é avisada para recarregar.
- **Visualizar 3D:** porta-paletes, áreas, docas, pilares e fluxos em 3D, com os **lotes reais do inventário** nas posições onde estão (`cargo_lot_positions`: um lote pode ocupar várias posições). Lote antigo só com endereço e sem posições aparece com paletes estimados. Cores padrão, por cliente ou por situação (liberada, retida, perigosa); clicar num palete mostra o endereço e os lotes. Indicadores de posições, ocupação, paletes, docas e área, e ocupação por rua (clicar foca a rua no 3D).
- **Seed:** o Armazém 1 (ARM-W1) já vem desenhado (80 × 60 m, 6 ruas de porta-paletes, blocados RUA-A a RUA-F, 8 docas) e com 60 lotes de demonstração `DEMO-3D-###` distribuídos nas posições.

### Integrações e EDI (menu Integrações)

Permissões: `integrations.view` para ver, `integrations.manage` para cadastrar conectores, buscar arquivos, corrigir e reenviar.

- **Como o EDI chega:** o SFTP do terminal (OpenSSH com chroot, por exemplo) expõe a cada armador uma pasta. O armador grava o COPARN em `entrada`; o Docka lê essa pasta a cada `EDI_POLL_SECONDS` (padrão 60 s) ou em **Buscar arquivos agora**, guarda o original e move o arquivo para `entrada/processados` (ou `duplicados`, se o mesmo conteúdo já chegou). As pastas ficam em `EDI_DIR` (padrão `<STORAGE_DIR>/edi-troca`), uma por cliente; o caminho exato aparece na tela.
- **COPARN → bookings:** cada mensagem cria, altera (inclusive rolagem de navio) ou cancela o booking do armador do conector. O navio é achado pelo IMO e pela viagem (TDT). Mensagem com erro (porto inexistente, navio não encontrado, tipo ISO inválido) não altera nada e fica com o erro apontando a linha do arquivo.
- **Correção:** porto ou tipo ISO errado se corrige com um **de-para** (ex.: BEANT → BEANR) direto no erro; o arquivo é reprocessado na hora e o de-para vale para os próximos arquivos do mesmo armador. **Reprocessar** relê o original; **Avisar armador (APERAK)** grava na pasta `saida` um APERAK com as mensagens recusadas (texto em inglês).
- **CODECO:** as passagens no gate (entrada e saída) dos contêineres do armador vão em CODECO para a pasta `saida`, automaticamente a cada leitura ou em **Gerar CODECO**, só o que é novo desde o último envio.
- **Conectores:** cadastro de TOS, WMS, GOS, Receita, TMS etc., com pausa/retomada e **Testar conexão** (pastas no EDI por arquivo; chamada HTTP de verdade em REST/SOAP/webhook; os demais protocolos dizem que o teste não está disponível daqui). Senhas não passam pela tela: só o nome da credencial.
- **Mensagens com sistemas e filas do broker:** mostram o que os conectores registram (fila, falhas, DLQ), com **recolocar na fila** e **descartar** (fica na auditoria). Sem um conector desses trocando mensagens, os quadros dizem isso; nada é inventado.
- **Arquivos de exemplo:** `bash scripts/edi-exemplos/copiar.sh` copia 3 arquivos (um com 6 mensagens e um erro de porto, um quebrado e um da Atlântico Sul) para as pastas do seed; depois é só clicar em **Buscar arquivos agora**.

### Gate – console do operador (menu Gate)

Permissões: operar `gate.operate` · liberar com ressalva `gate.override` (administrador e supervisor).

- **Pistas:** as áreas "gate de entrada" e "gate de saída" do cadastro de áreas. Pista fora de operação aparece em vermelho com o motivo e não libera ninguém.
- **Identificação:** QR Code do app (`DOCKA:…`), referência `AG-…` ou placa do cavalo. Abre a visita do caminhão no pré-gate e o agendamento passa a "No terminal".
- **Fila:** na pista de entrada, os caminhões no pré-gate (com o tempo de espera e um sinal: tudo certo, adiantado, atrasado, fora da tolerância, carga bloqueada, no balcão); na pista de saída, os caminhões no pátio.
- **Na pista:** as checagens do agendamento refeitas na hora real (motorista, CNH, Gate Pass, veículo, lista de bloqueio, carga, booking), mais:
  - pontualidade: até 60 min adiantado e 30 min atrasado (fora disso, vermelho);
  - janela do navio na hora da chegada (cutoff; respeita o "override cutoff" do booking);
  - carga bloqueada não sai (retirada);
  - conferência física de cada contêiner que passa carregado: número lido × agendado, lacre lido × esperado (exportação: o do agendamento; importação: o do pátio), avarias por parte (porta, teto, lateral, piso, furo, frontal, canto) e, na exportação, balança × VGM declarado (até 5%).
- **Decisão:** verde → "Liberar entrada"; amarelo → "Liberar com ressalva"; vermelho → só "Liberar mesmo assim" de quem tem `gate.override`, com justificativa (fica no EIR e no histórico). Também "Enviar ao balcão" (geral, aduana, carga perigosa) e "Recusar" com motivo.
- **Ao liberar:** EIR por contêiner (`EIR AAMM-00001`), avarias no relatório de avarias, pátio atualizado (exportação e vazio entram; importação e vazio retirado saem), aviso ao app do motorista com o destino, agendamento em "No terminal" → "Concluído" na saída.
- **No-show automático:** agendamento cuja janela terminou há mais que a tolerância de atraso, sem o caminhão chegar.
- **Movimentos:** últimas entradas, saídas, recusas e balcão, com entradas do dia, tempo médio no terminal, recusas e caminhões no pátio. Atualiza sozinho a cada 30 s.
- As tolerâncias de cada terminal ficam em `facilities.settings` → `{"gate": {"earlyToleranceMin": 60, "lateToleranceMin": 30, "vgmTolerancePct": 5}}`.
- Câmeras (OCR) e balança ainda são digitadas; quando houver integração, os mesmos campos passam a ser preenchidos pela leitura.

### Agendamentos (menu Agendamentos)

Caminhões agendados nas janelas do gate. Permissões: ver `appointments.view` · criar e remarcar `appointments.create` · cancelar `appointments.cancel`.

- **Lista do dia:** filtros por instalação, dia, operação, transportadora e busca (referência, placa, contêiner, booking, BL, documento, motorista). Abas por situação com contagem: aguarda liberação, confirmados, a caminho, no terminal, concluídos, no-show, cancelados. Colunas: referência, janela, operação, transportadora/motorista, placas, unidade e documento, liberação (bloqueios da carga) e situação.
- **Detalhe:** motorista, transportadora, placas, carga, QR Code do motorista, checagens, histórico (criado, remarcado, cancelado, mudanças de situação, com quem e por onde) e ações: reenviar QR Code, remarcar janela, conferir liberação de novo, marcar no-show (depois do fim da janela) e cancelar com motivo.
- **Novo agendamento:** operação, transportadora, prioridade, carga conforme a operação (importação: contêiner + BL/DI; exportação: contêiner + booking, reefer/perigosa; retirada de vazio: booking; devolução: contêiner; carga solta e outras: descrição, volumes, peso), motorista, cavalo e carreta da transportadora, e as janelas do dia com as vagas. A conferência roda enquanto se preenche.
- **Regras conferidas (no servidor, também ao gravar):**
  - janela: fechada, já passou, lotada, só vagas de prioritários, cota da transportadora (restrição "cota por transportadora");
  - motorista: vínculo com a transportadora, situação, cadastro aprovado, CNH na data da janela, integração de segurança, Gate Pass;
  - veículo e carreta: bloqueados, CRLV vencido, de outra transportadora (aviso);
  - lista de bloqueio do terminal (motorista, veículo ou transportadora);
  - carreta: um contêiner de qualquer tamanho, ou no máximo **dois, só se os dois forem de 20'** (tipo ISO começando com 2). O tipo vem do formulário ou, em branco, do pátio;
  - contêiner: dígito verificador ISO 6346, já em outro agendamento ativo, no pátio (aviso quando não está), bloqueios de carga (aduana, armador, pagamento…) → o agendamento fica **aguardando liberação**;
  - navio: o booking leva à visita e ao armador; a janela inteira precisa estar entre a abertura do recebimento e o cutoff (seco, reefer ou perigoso, com o cutoff próprio do armador no VSA); na retirada de vazio, a liberação de vazios; na importação, o início da entrega. Booking que não está no Docka: escolha o navio.
- Erros (✕) impedem o agendamento; avisos (!) não. Duas pessoas não pegam a última vaga ao mesmo tempo (a janela é travada ao gravar).
- **Usuário de transportadora** (usuário com empresa no cadastro) vê e agenda só para a própria transportadora, sem prioridade e sem no-show.
- Número `AG-000001` único por cliente. Avisos de criação, remarcação e cancelamento vão para a fila `notifications` (push para o motorista com usuário no app, no app para a transportadora).

### Janelas do gate (Janelas › Janelas do gate)

Capacidade e ocupação do gate por hora e tipo de operação (importação, exportação, vazios, carga solta, ova…). Permissões: ver `slots.view` · alterar `slots.manage`.

- **Grade do dia:** uma linha por horário e uma coluna por tipo de operação, com "agendados/capacidade" e a ocupação em cores (< 60%, 60–84%, 85–99%, lotada, fechada). Janelas que já passaram ficam apagadas. Os tipos podem ser escondidos pelos botões acima da grade.
- **Indicadores:** capacidade do dia, agendados e vagas livres, ocupação e janelas fechadas.
- **Navios no dia:** visitas com recebimento aberto ou com abertura, cutoff ou início de retirada no dia. Os marcos também aparecem na coluna de horário da grade.
- **Janela selecionada:** agendados, livres, ocupação, capacidade (+/− e salvar, ou "voltar ao modelo"), fechar com motivo / reabrir, avisar as transportadoras e a lista de agendamentos (placa, transportadora, contêineres, situação). A capacidade não pode ficar abaixo do que já está agendado.
- **Modelo semanal:** para cada tipo de operação, os dias da semana, o horário (das/até, 24:00 = meia-noite), o tamanho da janela (15 min a 4 h), a capacidade, as vagas reservadas para prioritários e a vigência. Ao salvar, as janelas de hoje até 30 dias à frente são criadas ou acertadas. Janelas com ajuste manual, ou com mais agendados que a capacidade nova, não mudam. Dois horários do mesmo tipo não podem se sobrepor nos mesmos dias e vigência.
- **Restrições:** fechamento, redução de capacidade ou cota por transportadora num período, para um tipo ou para todos, com motivo e aviso opcional às transportadoras. Aparecem como faixas acima da grade e podem ser removidas.
- **No banco:** `sync_time_slots(instalação, de, até)` gera as janelas a partir do modelo; `v_time_slots` traz cada janela com a capacidade efetiva (restrições aplicadas) e as vagas livres; um gatilho em `appointments` mantém o número de agendados de cada janela. O agendamento vai usar esses três.
- Os avisos vão para a fila `notifications` (canal no app, modelo `slot_notice`), um por usuário da transportadora, no idioma dele.

### Programação de navios (Janelas › Programação de navios)

Visitas dos navios ao terminal, com os campos de uma Vessel Visit do Navis N4. Permissões: ver `vessels.view` · alterar `vessels.manage`.

- **Plano de atracação:** cada berço é uma linha e o tempo corre para a direita (7, 14 ou 30 dias). A barra fica na altura dos cabeços ocupados. Tracejada = previsto, cheia = atracado de fato. Clique na barra para abrir a visita.
- **Lista:** abas por fase (Em andamento, Atracados, Concluídos, Fechados, Cancelados, Todos), busca por visita, navio, IMO ou viagem, e situação do recebimento de exportação (aberto até / abre em / encerrado).
- **Visita:** referência (sugerida a partir do navio + viagem de saída), classificação (longo curso, feeder, barcaça), armador, serviço, viagens e call numbers, próxima instalação e as marcas *sem acesso de clientes*, *common carrier* e *dray off*.
- **Horários:** ETA/ETB/ETD, publicados, ATA/ATD, fora do porto, prático, início/fim da operação, fim da descarga e terno. Ao avançar a fase, o horário real em branco é preenchido sozinho.
- **Janelas do gate:** abertura do recebimento, cutoff seco, reefer e perigoso (em branco = vale o seco), retirada de vazios, deadlines de VGM e documentos, início da retirada de importação e primeiro dia livre. A tabela **Situação do gate agora** mostra, por armador, o que o gate libera ou recusa neste momento.
- **Armadores (VSA):** cada armador com as próprias viagens e, se precisar, as próprias datas de janela.
- **Atracação:** berço, bordo, cabeços de proa e popa, horários previstos e reais. Mudança de berço entra como atracação nº 2. Avisa conflito com outra visita no mesmo berço, nos mesmos cabeços e horários.
- **Fases:** Criada → A caminho → Chegou → Em operação → Operação concluída → Partiu → Fechada → Arquivada, ou Cancelada (não deixa cancelar visita com bookings). Uma visita pode ser **travada** com motivo; travada, ou a partir de Operação concluída, o gate não recebe carga.
- **Berços** são cadastrados em *Cadastros › Áreas e pistas*, tipo "Cais / berço", com comprimento e faixa de cabeços. **Serviços marítimos** (linhas regulares) ficam em *Cadastros › Serviços marítimos*.
- A regra do gate fica no banco: `vessel_gate_check(visita, armador, tipo, quando, override_cutoff)` devolve vazio (liberado) ou o motivo. O agendamento vai usar essa função.

### Regras de usuários e perfis

- **Sem escalada de privilégio:** ninguém concede a outra pessoa, nem coloca num perfil, uma permissão que o próprio perfil não tem.
  - A exceção são os acessos externos: portal da transportadora e app do motorista.
  - Isso é conferido na API.
- **Proteção contra erros contra si mesmo:** ninguém desativa o próprio usuário nem altera os próprios perfis.
- **Perfis do sistema:** são iguais para todos os clientes e o banco não deixa nenhum cliente alterá-los (migração 010).
- **Novo usuário:**
  - recebe uma **senha temporária**, mostrada uma única vez para o administrador repassar;
  - no primeiro acesso, o sistema exige a troca, seguindo a política do cliente: tamanho, maiúscula/minúscula, número, símbolo e diferente das últimas 5 senhas.
- **Senha vencida:** se a política tiver validade de senha, a troca também é pedida na entrada.
- **Minha senha:** cada pessoa troca a própria senha no menu do usuário. As sessões dela em outros aparelhos são encerradas.

### Regras de motoristas

- **Brasileiros:** o CPF é obrigatório e validado pelos dígitos. A CNH também é validada pelos dígitos. O número de telefone precisa ter DDD.
- **Estrangeiros** (Mercosul e outros): informam o tipo e o número do documento do país, e a habilitação estrangeira não passa pela validação brasileira.
- **Aprovação:** para aprovar, é preciso que a CNH enviada esteja aprovada e dentro da validade.
- **Reprovação:** reprovar a CNH reprova o motorista.
- **Volta para análise:** acontece quando chega uma CNH nova, ou quando o número, a categoria ou a validade da CNH são alterados.
- **Categoria da CNH:** categorias que não permitem dirigir caminhão (A, B, AB) geram um aviso na tela.

### Arquivos enviados

- **Onde ficam:** em `STORAGE_DIR`, numa pasta por cliente, nunca numa pasta pública.
- **Entrega:** só a API entrega o arquivo, depois de conferir a sessão, a permissão e o cliente.
- **Tipo do arquivo:** é conferido pelo conteúdo, e não pelo nome. São aceitos PDF, JPG, PNG e WEBP, com até 10 MB.
- **Produção:** coloque `STORAGE_DIR` fora da pasta do código e inclua essa pasta no backup.

## Como funciona o login

- **Senha:** guardada só como hash argon2id.
  - Quando a resposta é de erro, ela não revela se o e-mail existe.
  - Após 5 erros, a conta fica bloqueada por 15 minutos e um alerta de segurança é gerado. Os limites vêm de `security_policies` e são configuráveis por cliente.
- **Sessão:** fica num cookie `HttpOnly` e `SameSite=Lax`, que o JavaScript da página não consegue ler.
  - No banco fica só o SHA-256 do cookie.
  - A sessão expira por inatividade (30 min) ou por tempo máximo (12 h).
  - Com "Manter conectado", a sessão dura 14 dias.
  - "Sair" encerra a sessão no servidor, não só no navegador.
- **Instalação e perfil:** escolhidos depois da senha. As permissões vêm do perfil escolhido. Por exemplo, `registry.view` permite ver cadastros e `registry.manage` permite alterá-los.
- **Dois usuários de banco:**
  - `auth_user` (papel `app_auth`) acessa só as tabelas de login. Ele precisa achar o e-mail antes de saber de qual cliente é.
  - `api_user` (papel `app_runtime`) faz todo o resto, sempre filtrado pelo cliente da sessão.
- **Proxy:** a web repassa `/api/*` para a API, então o navegador só conversa com um endereço. Em produção, a API não precisa ficar exposta.
- **Ainda não implementado:**
  - **Verificação em duas etapas.** Se a política do cliente exigir (`mfa_required`, padrão `true`), o login é **recusado** com aviso. O seed desliga essa exigência só para os clientes de teste.
  - SSO e envio de SMS (o código do motorista fica na Caixa de saída enquanto não houver provedor).

## Testes

```bash
npm test -w @docka/shared                 # CNPJ e validações
npm run test:e2e -w @docka/api            # login, permissões, empresas e isolamento (com a API rodando)
DATABASE_ADMIN_URL=postgres://postgres:SENHA@localhost:5432/docka npm run test:e2e -w @docka/api   # inclui o teste de bloqueio
npm run check:i18n                        # os 3 idiomas com as mesmas chaves
```

Os testes de ponta a ponta **criam registros de teste** (motoristas "José Carlos Teste", veículos com placa aleatória…). Rode-os só no banco de desenvolvimento.

## Idiomas

- **Textos:** vêm de `packages/i18n/build_catalogs.py`. Ele gera os três `.json` e garante que todos tenham as mesmas chaves.
- **Erros da API:** saem como `{ code, message, fields }`, com a mensagem já traduzida conforme o `Accept-Language`.
- **Preferência do usuário:** o idioma escolhido no cabeçalho fica gravado em `users.locale` e vale também para e-mails e avisos.

## Produção (Hostinger VPS)

- **API e web:** dois processos Node com PM2, atrás do Nginx com HTTPS.
- **Proxy:** o Nginx só precisa encaminhar para a web (porta 3100), porque a web já repassa `/api`.
- **`apps/api/.env`:**
  - use `COOKIE_SECURE=true`;
  - troque as senhas de `api_user` e `auth_user`;
  - nunca rode `scripts/dev-seed.sql`, porque ele cria usuários com senha conhecida.
- **`apps/web/.env.local`:** remova `SHOW_DEV_HINT`.
