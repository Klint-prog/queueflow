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
    │   └── package.json
    ├── public/
    │   ├── index.html      <- Landing page
    │   ├── tv.html         <- Painel TV (tela cheia)
    │   ├── admin.html      <- Painel administrativo
    │   ├── theme.css       <- Tema compartilhado (dark + glassmorphism)
    │   └── info.js         <- Clima + notícias da região (usado em / e /tv)
    └── data/
        └── state.json      <- Estado persistido (auto-gerado)

## Instalacao rapida

    docker compose up -d --build

Acesse: http://IP-DO-SERVIDOR:3000

## URLs

    http://IP:3000/        -> Landing page
    http://IP:3000/tv      -> Painel TV (colocar na TV da recepcao)
    http://IP:3000/admin   -> Painel administrativo (atendentes)
    http://IP:3000/api/state -> API REST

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

## API REST

    GET  /api/state                           -> Estado completo
    POST /api/ticket    {serviceId,name,priority}  -> Emitir senha
    POST /api/call-next {counterId}           -> Chamar proximo
    POST /api/done      {code}                -> Finalizar atendimento
    POST /api/skip      {code}                -> Pular senha
    POST /api/recall    {code}                -> Rechamar na TV
    POST /api/config    {orgName,orgSubtitle} -> Configurar
    POST /api/services  {action,service}      -> Gerenciar servicos
    POST /api/counters  {action,counter}      -> Gerenciar guiches
    POST /api/reset     {what:'day'/'all'}    -> Reset
    GET  /api/news?cidade=X&uf=SP             -> Manchetes da região (Google News RSS, cache de 10 min)

## WebSocket

Conecte em ws://IP:3000 (Socket.io).
Evento 'state' e emitido a cada mudanca.

## Comandos uteis

    docker compose logs -f          -> Ver logs
    docker compose restart          -> Reiniciar
    docker compose down             -> Parar
    docker compose down -v          -> Parar e apagar dados
    docker compose up -d --build    -> Atualizar apos mudancas

## Backup

    docker compose exec queueflow cat /app/data/state.json > backup.json
