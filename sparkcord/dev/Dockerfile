# syntax=docker/dockerfile:1.7-labs
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Sparkcord's server image: the released one-container Fluxer image with Sparkcord's API
# and web app in place of Fluxer's. Everything else in it (gateway, media proxy, database,
# edge...) is the release as published, so the code here must be based on that same
# release: sparkcord/UPSTREAM holds its version, passed in as BASE_IMAGE.
#
# `dev.sh build` (from source) and `install.sh` (from a server bundle) run it. The two
# inputs are named build contexts, and don't depend on the processor type:
#   api     the API bundle (fluxer_api/dist)
#   assets  anything with the built web app in /dist

ARG BASE_IMAGE
FROM ${BASE_IMAGE}
USER root
# The release ships .br files next to the web app's; they'd be served in place of ours.
# emoji/, avatars/, badges/, web/, email/ and desktop/ come from the release and stay.
RUN cd /opt/fluxer/current \
	&& rm -rf api/dist app/static/assets \
	&& find app/static -maxdepth 1 -type f ! -name 'LICENSE' ! -name 'THIRD_PARTY_LICENSES.md' -delete
COPY --from=api --exclude=**/*.map . /opt/fluxer/current/api/dist/
COPY --from=assets --exclude=**/*.map /dist/ /opt/fluxer/current/app/static/
USER 65532:65532

ARG SPARKCORD_VERSION=dev
LABEL org.opencontainers.image.title="sparkcord" \
	org.opencontainers.image.source="https://github.com/Sparkwave2/sparkcord" \
	quest.watermelon.sparkcord.version="${SPARKCORD_VERSION}"
