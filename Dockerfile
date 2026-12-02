# syntax=docker/dockerfile:1
# Imagem do ZapFlow OS. Base da contribuição do @Isaaccelso (PR #1).
# Dados (banco, chave local, sessão do WhatsApp, mídia) ficam no volume /app/data.

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
COPY scripts/check-node.cjs ./scripts/
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-bookworm-slim AS dependencias
WORKDIR /app
COPY package*.json ./
COPY scripts/check-node.cjs ./scripts/
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-bookworm-slim AS runtime
# python3: motor de propostas e contratos (só biblioteca padrão)
# poppler-utils: pdftotext, para importar relatórios de anúncios em PDF
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 poppler-utils \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4180
WORKDIR /app
COPY --from=dependencias --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/server ./server
COPY --from=build --chown=node:node /app/dist ./dist
RUN mkdir -p /app/data && chown node:node /app/data
VOLUME ["/app/data"]
EXPOSE 4180
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4180/api/auth/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.mjs"]
