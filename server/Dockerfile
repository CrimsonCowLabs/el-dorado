FROM node:22-slim AS build
WORKDIR /app
COPY package.json ./
COPY server/package.json server/
# The Plugin API package (ADR-0008, #145), a file: dependency of server/package.json.
COPY packages/plugin-api packages/plugin-api
RUN npm install --workspace server --include-workspace-root=false || npm install --prefix server
COPY server/tsconfig.json server/
COPY server/src server/src
RUN npm run build --prefix server

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
# server/package.json's file:../packages/plugin-api resolves to /packages/plugin-api from /app.
COPY packages/plugin-api /packages/plugin-api
COPY server/package.json ./
RUN npm install --omit=dev
COPY --from=build /app/server/dist ./dist
# No plugins: the loader looks for /openterminal.config.json, which this image doesn't have.
# To bake plugins in, see "Plugins" in the README.
EXPOSE 4000
CMD ["node", "dist/index.js"]
