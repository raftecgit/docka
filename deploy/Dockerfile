# Imagem única do Docka (API, web e tarefas de banco). Construída a partir da raiz do projeto:
#   docker compose -f deploy/docker-compose.yml build
FROM node:22-bookworm

ENV NEXT_TELEMETRY_DISABLED=1 \
    TZ=America/Sao_Paulo
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client tzdata \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/i18n/package.json packages/i18n/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund

COPY . .
# a web repassa /api/* para a API; o endereço entra no build (rewrites do Next)
ARG API_INTERNAL_URL=http://api:3001
ENV API_INTERNAL_URL=${API_INTERNAL_URL} \
    NODE_ENV=production
RUN npm run build && chmod +x deploy/*.sh

EXPOSE 3001 3100
