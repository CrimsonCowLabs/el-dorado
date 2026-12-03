FROM node:22-slim AS build
WORKDIR /app
# web/package.json's file:../packages/plugin-api resolves to /packages/plugin-api from /app
# (ADR-0008, #145), and its postinstall runs the plugin entry generator in scripts/.
COPY packages/plugin-api /packages/plugin-api
COPY web/package.json ./
COPY web/scripts ./scripts
RUN npm install
COPY web/ ./
# prebuild regenerates generated/webPlugins.ts from /openterminal.config.json, which this
# image doesn't have, so it builds with no plugins. To bake plugins in, see "Plugins" in the README.
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
EXPOSE 3000
CMD ["node", "server.js"]
