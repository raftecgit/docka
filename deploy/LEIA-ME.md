# Docka na VPS (demonstração com Docker)

Tudo roda em contêineres: **PostgreSQL próprio do Docka**, **API**, **web** e duas tarefas de banco
(`setup`, que prepara o banco ao subir, e `refresh`, que renova os dados de demonstração todo dia às 05:00).
Nada é instalado na VPS além do que já existe (Docker). O PostgreSQL do Docka não abre porta na VPS,
então não conflita com outro PostgreSQL que já esteja rodando nela. Só a web fica exposta, na porta 8088.

Os dados e usuários de demonstração são os mesmos do desenvolvimento (ana@docka.dev, carlos@docka.dev,
transportadora@docka.dev…, senha `Docka@2026!`). A senha não aparece na tela de login.

## 1. Enviar e abrir o pacote

No seu computador:

```bash
scp ~/Downloads/docka.zip root@IP_DA_VPS:/opt/
```

Na VPS (por SSH):

```bash
cd /opt && unzip -q docka.zip && cd docka/deploy
cp .env.example .env
```

## 2. Configurar o `.env`

Gere três senhas para o banco (uma por vez) e cole no `.env`:

```bash
openssl rand -hex 20
nano .env
```

- `POSTGRES_PASSWORD`, `API_DB_PASSWORD`, `AUTH_DB_PASSWORD`: as senhas geradas.
- `PUBLIC_URL`: o link que você vai divulgar (ex.: `https://docka.seudominio.com.br`).
- `COOKIE_SECURE`: deixe `false` até o link com HTTPS funcionar (passo 5).
- `DEMO_PASSWORD`: vazio mantém `Docka@2026!` para todos os usuários de demonstração.
- `SMTP_*` e `MAIL_FROM`: opcionais. Sem eles, os e-mails (convites, nova senha, avisos) não saem do
  servidor e ficam em **Cadastros › Caixa de saída**, onde dá para mostrar e abrir o link. Veja "E-mails" abaixo.

## 3. Subir

```bash
docker compose up -d --build
```

A primeira vez leva alguns minutos (build da imagem e do banco). Acompanhe:

```bash
docker compose logs -f setup     # termina com "pronto: …"
docker compose ps                # api, web, db e refresh "running"; setup "exited (0)"
```

## 4. Testar pelo IP

Abra `http://IP_DA_VPS:8088`. Se não abrir, libere a porta 8088 no firewall da VPS
(no hPanel: VPS › Firewall) ou com `ufw allow 8088/tcp`.

## 5. Link com HTTPS

1. No DNS do domínio, crie um registro **A** do subdomínio (ex.: `docka`) apontando para o IP da VPS.
2. No painel da VPS, crie um **proxy reverso / site** para esse subdomínio apontando para
   `http://127.0.0.1:8088` (ou `http://IP_DA_VPS:8088`) e ative o **SSL (Let's Encrypt)**.
3. No `.env`: `PUBLIC_URL=https://…` e `COOKIE_SECURE=true`. Depois:

```bash
docker compose up -d
```

Com o link funcionando, pode fechar a porta 8088 no firewall, se o proxy do painel acessa por 127.0.0.1.

## E-mails

Sem servidor de e-mail, nada sai do Docka: convites, links de "esqueci minha senha" e avisos de
agendamento ficam em **Cadastros › Caixa de saída** (usuário `ana@docka.dev`). Na demonstração, abra
o e-mail ali e clique no botão para mostrar o fluxo.

Os links dos e-mails usam o `PUBLIC_URL`. Enquanto não houver domínio, use `PUBLIC_URL=http://IP_DA_VPS:8088`.

Para enviar de verdade com o e-mail do seu domínio na Hostinger (crie antes uma caixa, ex.: `no-reply@seudominio.com.br`):

```
SMTP_HOST=smtp.hostinger.com
SMTP_PORT=465
SMTP_USER=no-reply@seudominio.com.br
SMTP_PASS=a-senha-dessa-caixa
MAIL_FROM=Docka <no-reply@seudominio.com.br>
```

Depois `docker compose up -d`. A Caixa de saída passa a mostrar "Os e-mails saem pelo servidor…" e
cada e-mail fica "Enviado" ou "Falhou" (com o motivo; o Docka tenta de novo até 5 vezes). E-mails que
ficaram "Retidos" antes podem ser reenviados pelo botão **Enviar de novo**.

## App do motorista

Fica em `https://SEU_DOMINIO/motorista` e funciona no navegador do celular (pode ser instalado na tela
inicial). Motorista de demonstração: **Rafael Souza**, CPF `742.951.368-91` (Rodolog Sul), com
viagens hoje e amanhã.

O motorista entra com o CPF e um código de 6 dígitos por SMS. Ainda não há provedor de SMS contratado:
o SMS fica em **Cadastros › Caixa de saída**. Para a demonstração, `DRIVER_CODE_ON_SCREEN=true` no
`.env` faz o código aparecer na própria tela do app. Com motoristas reais, volte para `false`.

As notificações no celular (quando o gate chama) precisam de HTTPS, que o seu domínio já tem.
No Android funcionam no Chrome; no iPhone, só com o app adicionado à tela inicial (iOS 16.4 ou mais novo).

## Atualizar para uma versão nova

O código fica em github.com/raftecgit/docka (privado). Na VPS:

```bash
cd /docker/docka && ./deploy/atualizar-vps.sh
```

O script baixa a versão nova (`git pull`), mantém o `.env` e o `docker-compose.override.yml` (que não
vão para o GitHub), acrescenta ao `.env` as configurações novas com o valor do exemplo, reconstrói e
sobe. O banco e os arquivos ficam nos volumes do Docker (`docka_db-data` e `docka_storage`) e não se
perdem; o `setup` aplica só as migrações novas.

## Backup

```bash
./backup.sh        # gera backups/docka-AAAAMMDD-HHMM.dump e backups/storage-….tar.gz (guarda 14 dias)
```

Para rodar todo dia, `crontab -e` e acrescente:
`30 4 * * * cd /docker/docka/deploy && ./backup.sh >> backups/backup.log 2>&1`

## Comandos úteis

```bash
docker compose logs -f api web      # ver o que está acontecendo
docker compose restart api web      # reiniciar
docker compose run --rm setup       # renovar os dados de demonstração agora
docker compose down                 # parar (os dados ficam)
```
