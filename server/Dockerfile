# Which commit this image is built from (#164): {"sha","builtAt"} from the repo's .git,
# or the GIT_SHA/BUILD_TIME build args if given; "dev" if neither is available.
# The bind mount re-runs this step whenever the checkout changes, and copies nothing.
FROM node:22-slim AS build-info
ARG GIT_SHA=
ARG BUILD_TIME=
RUN --mount=type=bind,target=/ctx sh /ctx/scripts/build-info.sh /ctx > /build-info.json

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
# Read by dist/buildInfo.js and served at GET /api/version.
COPY --from=build-info /build-info.json ./build-info.json
# No plugins: the loader looks for /openterminal.config.json, which this image doesn't have.
# To bake plugins in, see "Plugins" in the README.
EXPOSE 4000
CMD ["node", "dist/index.js"]
