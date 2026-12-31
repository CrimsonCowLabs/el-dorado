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
COPY package.json ./
COPY server/package.json server/
# The Plugin API package (ADR-0008, eodgooch/OpenTerminal#145), a file: dependency of server/package.json.
COPY packages/plugin-api packages/plugin-api
# The market calendar package (ADR-0012, eodgooch/OpenTerminal#208), another file: dependency.
COPY packages/market-calendar packages/market-calendar
# The settings catalogue (#219), another file: dependency, shared with the web.
COPY packages/settings-catalogue packages/settings-catalogue
RUN npm install --workspace server --include-workspace-root=false || npm install --prefix server
COPY server/tsconfig.json server/
COPY server/src server/src
RUN npm run build --prefix server

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
# server/package.json's file:../packages/plugin-api, file:../packages/market-calendar and
# file:../packages/settings-catalogue resolve to /packages/... from /app.
COPY packages/plugin-api /packages/plugin-api
COPY packages/market-calendar /packages/market-calendar
COPY packages/settings-catalogue /packages/settings-catalogue
COPY server/package.json ./
RUN npm install --omit=dev
COPY --from=build /app/server/dist ./dist
# Read by dist/buildInfo.js and served at GET /api/version.
COPY --from=build-info /build-info.json ./build-info.json
# The plugin set chosen above: nothing in a stock image with no extra plugins, so the
# loader finds no /eldorado.config.json and loads no plugins. See "Plugins in Docker" in the README.
COPY --from=plugin-set /out/ /
EXPOSE 4000
CMD ["node", "dist/index.js"]
