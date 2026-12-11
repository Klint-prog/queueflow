# QueueFlow

Sistema de Gerenciamento de Filas de Atendimento.
Clinicas, bancos, ONGs, cartorios, postos de saude.

## Stack
Node.js 20 + Express 4 + Socket.io 4 + Nginx (opcional)

## Estrutura
    queueflow/
    ├── Dockerfile
    ├── docker-compose.yml
    ├── nginx.conf
    ├── server/
    │   ├── index.js        <- API REST + WebSocket
    │   ├── package.json
    │   └── package-lock.json
    ├── .env.example        <- modelo da senha de admin (copie para .env)
    ├── public/
    │   ├── index.html      <- Landing page
    │   ├── tv.html         <- Painel TV (tela cheia)
    │   ├── admin.html      <- Painel administrativo
    │   ├── theme.css       <- Temas (Padrão, Claro, Escuro, Alto contraste)
    │   ├── theme.js        <- Seletor de tema + localStorage
    │   └── info.js         <- Clima + notícias da região (usado em / e /tv)
    └── data/
        └── state.json      <- Estado persistido (auto-gerado)

## Instalação rápida

Crie a senha de admin antes de subir (não commite o `.env`):

    cp .env.example .env
    # edite .env e defina ADMIN_PASSWORD

    docker compose up -d --build

O Compose repassa `ADMIN_PASSWORD` do `.env` para o container. Sem essa variável o servidor sobe, registra um aviso e recusa login e qualquer ação de administrador.

Na imagem Docker as dependências são instaladas com `npm ci` a partir de `server/package-lock.json`. Fora do Docker:

    cd server && npm ci
    ADMIN_PASSWORD='sua-senha' npm start

Acesse: http://IP-DO-SERVIDOR:3000

## URLs

    http://IP:3000/        -> Landing page
    http://IP:3000/tv      -> Painel TV (colocar na TV da recepcao)
    http://IP:3000/admin   -> Painel administrativo (atendentes)
    http://IP:3000/api/state -> API REST

## Temas

A aparência fica no aparelho (`localStorage`, chave `qf_theme`). Há um seletor **Tema** na página inicial, no admin (também na tela de login) e, na TV, um botão discreto no canto inferior esquerdo.

Temas: **Padrão** (aurora, o visual inicial), **Claro**, **Escuro** e **Alto contraste** (texto branco/amarelo sobre preto, para TV e leitura mais fácil).

Na TV o parâmetro `tema` vale junto com `cidade`, `uf`, `lat` e `lon`, e grava a escolha no aparelho:

    /tv?cidade=Campinas&uf=SP&lat=-22.9056&lon=-47.0608&tema=contraste

Valores: `padrao`, `claro`, `escuro`, `contraste` (ou `alto-contraste`).

## Porta 80 (sem numero na URL)

Edite docker-compose.yml:
    ports:
      - "80:3000"

## Clima e notícias da região

O painel da TV (`/tv`) e a página inicial (`/`) mostram clima e manchetes da região, sem chaves de API:

- **Localização:** geolocalização do navegador; se negada/indisponível, usa **São Paulo, SP**.
  Atenção: navegadores só liberam geolocalização em **HTTPS ou localhost**. Numa TV acessando por `http://IP:3000`,
  fixe a região pela URL: `/tv?cidade=Campinas&uf=SP&lat=-22.9056&lon=-47.0608`.
- **Clima:** [Open-Meteo](https://open-meteo.com) (atual + 4 dias), atualizado a cada 15 min.
- **Nome da cidade:** BigDataCloud `reverse-geocode-client` (sem chave).
- **Notícias:** o servidor Node busca o RSS do Google Notícias (pt-BR) em `/api/news` (evita CORS), com cache de 10 min.
  Requer saída de internet do servidor. Se falhar, a TV mostra um aviso em português e tenta de novo.

## Autenticação do admin

A senha fica só na variável de ambiente `ADMIN_PASSWORD` (veja `.env.example`). Não há senha no código.

- `POST /api/login` com `{ "password": "..." }` devolve um token aleatório (`crypto.randomBytes`) e grava o cookie `qf_admin` (`HttpOnly`, `SameSite=Strict`, 12 horas). O atributo `Secure` só é enviado em HTTPS, para o painel seguir funcionando em `http://IP:3000`. O painel também guarda o token em `sessionStorage` e o envia em `Authorization: Bearer`.
- `POST /api/logout` encerra a sessão.
- A comparação da senha usa `crypto.timingSafeEqual` (sobre o hash SHA-256, para os tamanhos serem iguais).
- `/api/login` aceita no máximo 5 senhas incorretas por minuto por IP (memória do processo). Um login bem-sucedido não consome esse limite. Atrás do Nginx opcional, o IP é o cabeçalho `X-Real-IP` quando a conexão chega de localhost ou da rede Docker (`172.16.0.0/12`); um cliente direto em `10/8` ou `192.168/16` não escolhe o próprio limite enviando esse cabeçalho.
- Se `ADMIN_PASSWORD` não estiver definida, o login responde 503 e os POST de admin também. O console mostra um aviso. Nenhuma senha temporária é gerada.

Rotas públicas (sem login): páginas `/`, `/tv` e `/admin` (a tela de login), `GET /api/state`, `GET /api/sound-info` e `GET /api/news`. A TV continua recebendo o evento `state` sem autenticar.

Exigem sessão: `POST /api/ticket`, `/api/call-next`, `/api/done`, `/api/skip`, `/api/recall`, `/api/config`, `/api/services`, `/api/counters`, `/api/reset`, `/api/sound-config` e os eventos socket de mesmo nome (`ticket`, `call-next`, `reset`, `config`, alteração de guichê, etc.). Sem sessão a resposta é 401 e o evento socket é recusado.

## API REST

    GET  /api/state                           -> Estado completo (público)
    GET  /api/session                         -> 200 se a sessão de admin é válida
    POST /api/login     {password}            -> Abre sessão (cookie + token)
    POST /api/logout                          -> Encerra sessão
    POST /api/ticket    {serviceId,name,priority}  -> Emitir senha (admin)
    POST /api/call-next {counterId}           -> Chamar proximo (admin)
    POST /api/done      {code}                -> Finalizar atendimento (admin)
    POST /api/skip      {code}                -> Pular senha (admin)
    POST /api/recall    {code}                -> Rechamar na TV (admin)
    POST /api/config    {orgName,orgSubtitle} -> Configurar (admin)
    POST /api/services  {action,service}      -> Gerenciar servicos (admin)
    POST /api/counters  {action,counter}      -> Gerenciar guiches (admin)
    POST /api/reset     {what:'day'/'all'}    -> Reset (admin)
    POST /api/sound-config {enabled,chime,volume,customUrl} -> Som da TV (admin)
    GET  /api/news?cidade=X&uf=SP             -> Manchetes da região (público; Google News RSS, cache de 10 min)

## WebSocket

Conecte em ws://IP:3000 (Socket.io).
O evento `state` é emitido a cada mudança e a TV pode ouvir sem login.
Eventos que alteram a fila exigem sessão: cookie `qf_admin`, `auth.token` no handshake, ou o evento `authenticate` com `{ token }`. Sem sessão o servidor responde `{ error: "Não autorizado" }`.

## Comandos uteis

    docker compose logs -f          -> Ver logs
    docker compose restart          -> Reiniciar
    docker compose down             -> Parar
    docker compose down -v          -> Parar e apagar dados
    docker compose up -d --build    -> Atualizar apos mudancas

## Backup

    docker compose exec queueflow cat /app/data/state.json > backup.json
