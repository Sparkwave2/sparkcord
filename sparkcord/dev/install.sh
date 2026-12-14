#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Run on the server, inside an unpacked Sparkcord server bundle (dev.sh bundle): builds the
# sparkcord/fluxer:<version> and sparkcord/tracker:<version> images from it, and tags them
# as :current too. It starts and stops nothing. See UPDATE_SERVER.md for the rest.

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
version="$(cat VERSION)"
release="$(sed -n 's/^release=//p' UPSTREAM)"
docker build -f Dockerfile --build-arg BASE_IMAGE="ghcr.io/fluxerapp/fluxer:$release" \
	--build-arg SPARKCORD_VERSION="$version" --build-context assets=assets --build-context api=api \
	-t "sparkcord/fluxer:$version" -t sparkcord/fluxer:current tracker
docker build -t "sparkcord/tracker:$version" -t sparkcord/tracker:current tracker
echo "Built sparkcord/fluxer:$version and sparkcord/tracker:$version (Fluxer $release)."
