FROM node:20-alpine

LABEL maintainer="QueueFlow"
LABEL description="Sistema de Gerenciamento de Filas de Atendimento"

WORKDIR /app

COPY server/package*.json ./server/
WORKDIR /app/server
RUN npm install --omit=dev
WORKDIR /app

COPY server/ ./server/
COPY public/ ./public/

RUN mkdir -p /app/data && chmod 755 /app/data

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/api/state || exit 1

RUN addgroup -g 1001 -S nodejs && adduser -S queueflow -u 1001
RUN chown -R queueflow:nodejs /app
USER queueflow

CMD ["node", "server/index.js"]
