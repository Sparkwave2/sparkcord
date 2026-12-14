# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Sparkcord's server image: the released one-container Fluxer image with Sparkcord's API
# and web app in place of Fluxer's. Everything else in it (gateway, media proxy, database,
# edge...) is the release as published, so the code here must be based on that same
# release: sparkcord/UPSTREAM holds its version, and dev.sh passes it as BASE_IMAGE.
#
# Build it with `sparkcord/dev/dev.sh build`. The two extra inputs are:
#   api     fluxer_api/dist after `pnpm --filter fluxer_api run build`
#   assets  the `app-dist` stage of fluxer_app_proxy/Dockerfile (sparkcord/app-assets:dev)

ARG BASE_IMAGE
ARG ASSETS_IMAGE=sparkcord/app-assets:dev

FROM ${ASSETS_IMAGE} AS assets

FROM ${BASE_IMAGE}
USER root
# The release ships .br files next to the web app's; they'd be served in place of ours.
# emoji/, avatars/, badges/, web/ and desktop/ come from the release and stay.
RUN cd /opt/fluxer/current \
	&& rm -rf api/dist app/static/assets \
	&& find app/static -maxdepth 1 -type f ! -name 'LICENSE' ! -name 'THIRD_PARTY_LICENSES.md' -delete
COPY --from=api . /opt/fluxer/current/api/dist/
COPY --from=assets /dist/ /opt/fluxer/current/app/static/
USER 65532:65532

LABEL org.opencontainers.image.title="sparkcord" \
	org.opencontainers.image.source="https://github.com/Sparkwave2/sparkcord"
