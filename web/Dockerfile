# The plugin set (eodgooch/OpenTerminal#181, ADR-0010): which plugins this image has installed. PLUGIN_SET=batteries
# (the default) installs every first-party plugin in plugins/ but the example (the reference
# for plugin authors, #151), switched off, from eldorado.batteries.json; PLUGIN_SET=none
# (the stock image) installs none. Either stage leaves an overlay in /out that the stages
# below copy onto /: the config at /eldorado.config.json and each plugin under
# /app/node_modules. Only the chosen stage is built, so the stock build doesn't read plugins/
# at all.
# Either set can have extra plugins from npm (#144), listed in eldorado.extra.json.
#
# Everything down to "Which commit" is the same in server/Dockerfile and web/Dockerfile, so
# Docker runs these steps once and both images get the same plugins at the same versions.
ARG PLUGIN_SET=batteries

FROM node:22-slim AS plugins-none
RUN mkdir /out

FROM node:22-slim AS plugins-batteries
COPY packages/plugin-api /packages/plugin-api
COPY scripts/install-plugin-set.mjs /scripts/
COPY plugins /plugins
COPY eldorado.batteries.json /out/eldorado.config.json
RUN node /scripts/install-plugin-set.mjs /out/eldorado.config.json /plugins /out/app/node_modules

# The extra plugins. With none listed, this leaves the overlay as it is. A .npmrc for a private
# registry is passed as the build secret "npmrc", so it isn't kept in any layer.
FROM plugins-${PLUGIN_SET} AS plugin-set
COPY packages/plugin-api /packages/plugin-api
COPY scripts/install-npm-plugins.mjs /scripts/
COPY eldorado.extra.json /
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc \
    node /scripts/install-npm-plugins.mjs /eldorado.extra.json /out/eldorado.config.json /out/app/node_modules /packages/plugin-api

# Which commit this image is built from (eodgooch/OpenTerminal#164): {"sha","builtAt"} from the repo's .git,
# or the GIT_SHA/BUILD_TIME build args if given; "dev" if neither is available.
# The bind mount re-runs this step whenever the checkout changes, and copies nothing.
FROM node:22-slim AS build-info
ARG GIT_SHA=
ARG BUILD_TIME=
RUN --mount=type=bind,target=/ctx sh /ctx/scripts/build-info.sh /ctx > /build-info.json

FROM node:22-slim AS build
WORKDIR /app
# web/package.json's file:../packages/plugin-api resolves to /packages/plugin-api from /app
# (ADR-0008, eodgooch/OpenTerminal#145), and its postinstall runs the plugin entry generator in scripts/. Likewise
# file:../packages/market-calendar (ADR-0012, eodgooch/OpenTerminal#208) and
# file:../packages/settings-catalogue (#219).
COPY packages/plugin-api /packages/plugin-api
COPY packages/market-calendar /packages/market-calendar
COPY packages/settings-catalogue /packages/settings-catalogue
COPY web/package.json ./
COPY web/scripts ./scripts
RUN npm install
# The Plugin API's index.d.ts imports types from "react". TypeScript resolves that from the
# package's real path, /packages/plugin-api, which has no node_modules above it, so the types
# would turn to any and strict builds fail. In a checkout the repo root's node_modules serves;
# here /node_modules points at the web install's.
RUN ln -s /app/node_modules /node_modules
COPY web/ ./
# The plugin set chosen above. prebuild regenerates generated/webPlugins.ts from
# /eldorado.config.json, which a stock image with no extra plugins doesn't have, so it builds
# with none. Every listed plugin is compiled in, switched on or off. See "Plugins in Docker" in the README.
COPY --from=plugin-set /out/ /
# The web UI shows its own build SHA and flags when the API's differs (eodgooch/OpenTerminal#164). Next inlines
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
