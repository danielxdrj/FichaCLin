# Front do sistema e site institucional (builds do Vite) servidos pelo Caddy, que também faz o proxy de /api e o HTTPS.
# Contexto de build: raiz do repositório.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/site/package.json apps/site/
RUN npm ci --workspace apps/web --workspace apps/site --include-workspace-root=false
COPY apps/web apps/web
RUN npm run build -w apps/web
# Site institucional: usa os tokens de aparência e a foto do app (apps/web) e a tabela de planos da API.
# Os endereços ficam gravados no HTML: mudou PUBLIC_URL ou WWW_URL, a imagem precisa ser gerada de novo.
ARG APP_URL=
ARG WWW_URL=
COPY apps/api/src/domain/entitlements.ts apps/api/src/domain/
COPY apps/site apps/site
RUN APP_URL="$APP_URL" WWW_URL="$WWW_URL" npm run build -w apps/site

FROM caddy:2.8-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
COPY --from=build /app/apps/site/dist /srv-site
