# API de la app (las mismas funciones de Vercel) como un servicio normal de Node.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.api.json tsconfig.server.json ./
COPY api ./api
COPY server ./server
RUN npm run build:api && npm prune --omit=dev --ignore-scripts

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist-api ./dist-api
COPY package.json ./
USER node
EXPOSE 3000
CMD ["node", "dist-api/server/index.js"]
