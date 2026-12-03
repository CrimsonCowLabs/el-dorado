# Which commit this image is built from (#164): {"sha","builtAt"} from the repo's .git,
# or the GIT_SHA/BUILD_TIME build args if given; "dev" if neither is available.
# The bind mount re-runs this step whenever the checkout changes, and copies nothing.
FROM node:22-slim AS build-info
ARG GIT_SHA=
ARG BUILD_TIME=
RUN --mount=type=bind,target=/ctx sh /ctx/scripts/build-info.sh /ctx > /build-info.json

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
# The web UI shows its own build SHA and flags when the API's differs (#164). Next inlines
# NEXT_PUBLIC_* into the client bundle at build time, so they must be set for this step.
COPY --from=build-info /build-info.json /build-info.json
RUN NEXT_PUBLIC_BUILD_SHA="$(node -p 'require("/build-info.json").sha')" \
    NEXT_PUBLIC_BUILD_TIME="$(node -p 'require("/build-info.json").builtAt')" \
    npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
EXPOSE 3000
CMD ["node", "server.js"]
