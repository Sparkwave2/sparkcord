#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Local Sparkcord test server: the released one-container Fluxer image with Sparkcord's
# API and web app built from this checkout.
#
#   sparkcord/dev/dev.sh build       build-api + build-app + the server image
#   sparkcord/dev/dev.sh build-api   rebuild only the API (fast)
#   sparkcord/dev/dev.sh build-app   rebuild only the web app (slow the first time)
#   sparkcord/dev/dev.sh watch       rebuild the web app on file changes and serve it (fast)
#   sparkcord/dev/dev.sh sync-wasm   refresh the host's WASM modules after Rust changes
#   sparkcord/dev/dev.sh theme-images convert sparkcord/theme-images/* for the preset themes
#   sparkcord/dev/dev.sh up          start everything on http://localhost:8090
#   sparkcord/dev/dev.sh down        stop (keeps data)
#   sparkcord/dev/dev.sh logs [args] follow logs (e.g. `logs fluxer`)
#   sparkcord/dev/dev.sh ctl <args>  run a fluxerd command, e.g. `ctl ps` or `ctl logs api`
#   sparkcord/dev/dev.sh token       print the first-admin setup token
#   sparkcord/dev/dev.sh bundle      pack the last build into one file for a real server
#   sparkcord/dev/dev.sh clean       stop and delete the data, images and build cache
#
# Works in Git Bash on Windows, Linux and macOS. Needs Docker, curl, openssl
# and Node.js (pnpm is run through npx when it isn't installed).

set -euo pipefail

PORT="${SPARKCORD_PORT:-8090}"
DEV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$DEV_DIR/../.." && pwd)"
SERVER_DIR="$DEV_DIR/server"
ENV_FILE="$SERVER_DIR/compose.env"
# The Fluxer release this code is based on; the server image is built on top of it.
FLUXER_VERSION="$(sed -n 's/^release=//p' "$REPO_DIR/sparkcord/UPSTREAM" | tr -d '[:space:]')"
BASE_IMAGE="ghcr.io/fluxerapp/fluxer:$FLUXER_VERSION"
ASSETS_IMAGE="sparkcord/app-assets:dev"
IMAGE="sparkcord/fluxer:dev"

# Docker for Windows wants D:/... paths when Git Bash's own conversion is off.
native_path() {
	if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else echo "$1"; fi
}

pnpm_cmd() {
	if command -v pnpm >/dev/null 2>&1; then pnpm "$@"; else npx -y pnpm@11.27.0 "$@"; fi
}

compose() {
	local files=(-f "$DEV_DIR/compose.yaml")
	# While `dev.sh watch` runs, the server serves fluxer_app/dist from the host.
	[ -f "$SERVER_DIR/.watching" ] && files+=(-f "$DEV_DIR/compose.watch.yaml")
	(cd "$DEV_DIR" && docker compose --env-file "$ENV_FILE" "${files[@]}" "$@")
}

# set_env <file> <key> <value>
set_env() {
	local file="$1" key="$2" value="$3" tmp
	touch "$file"
	tmp="$(mktemp)"
	awk -v k="$key" -v v="$value" '
		BEGIN { done = 0 }
		index($0, k "=") == 1 { if (!done) { print k "=" v; done = 1 }; next }
		{ print }
		END { if (!done) print k "=" v }
	' "$file" >"$tmp"
	cat "$tmp" >"$file"
	rm -f "$tmp"
}

get_env() {
	{ grep -E "^$2=" "$1" 2>/dev/null || true; } | tail -n1 | cut -d= -f2-
}

# Settings for a server on plain HTTP at localhost. Passwords and keys are made by the
# server itself and live in its data volume.
cmd_setup() {
	mkdir -p "$SERVER_DIR"
	local env="$SERVER_DIR/fluxer.env"
	set_env "$ENV_FILE" SPARKCORD_PORT "$PORT"
	# Secret the tracker signs short-lived TURN credentials with (P2P file sharing).
	[ -n "$(get_env "$ENV_FILE" SPARKCORD_TURN_SECRET)" ] || set_env "$ENV_FILE" SPARKCORD_TURN_SECRET "$(openssl rand -hex 32)"
	set_env "$env" FLUXER_DOMAIN localhost
	set_env "$env" FLUXER_PUBLIC_SCHEME http
	set_env "$env" FLUXER_PUBLIC_PORT "$PORT"
	set_env "$env" FLUXER_PUBLIC_ORIGIN "http://localhost:$PORT"
	set_env "$env" FLUXER_EDGE_SITE_ADDRESS "http://localhost"
	set_env "$env" FLUXER_EDGE_PROTOCOLS "h1 h2"
}

cmd_build_api() {
	echo "Bundling fluxer_api..."
	(cd "$REPO_DIR" && pnpm_cmd install --frozen-lockfile --filter "fluxer_api..." >/dev/null)
	(cd "$REPO_DIR" && pnpm_cmd --filter fluxer_api run build)
	cmd_build_image
}

# Puts the API bundle and the web app on top of the released image. Takes seconds.
cmd_build_image() {
	docker image inspect "$ASSETS_IMAGE" >/dev/null 2>&1 || {
		echo "No web app build yet. Run: sparkcord/dev/dev.sh build-app" >&2
		exit 1
	}
	docker build -f "$DEV_DIR/Dockerfile" --build-arg BASE_IMAGE="$BASE_IMAGE" \
		--build-arg SPARKCORD_VERSION="$(git -C "$REPO_DIR" rev-parse --short HEAD 2>/dev/null || echo dev)" \
		--build-context assets="docker-image://$ASSETS_IMAGE" \
		--build-context api="$REPO_DIR/fluxer_api/dist" -t "$IMAGE" "$DEV_DIR/tracker"
}

# Packs the last build into one file that installs on any server with Docker, whatever its
# processor: sparkcord/dev/server-bundle/sparkcord-server-<commit>.tar.gz.
cmd_bundle() {
	local version out work cid
	version="$(git -C "$REPO_DIR" rev-parse --short HEAD)"
	out="$DEV_DIR/server-bundle"
	work="$out/sparkcord-server-$version"
	rm -rf "$out"
	mkdir -p "$work/assets"
	cid="$(docker create "$ASSETS_IMAGE" true)"
	docker cp -q "$cid:/dist" "$(native_path "$work")/assets/dist"
	docker rm "$cid" >/dev/null
	cp -r "$REPO_DIR/fluxer_api/dist" "$work/api"
	cp -r "$DEV_DIR/tracker" "$DEV_DIR/caddy.d" "$DEV_DIR/Dockerfile" "$REPO_DIR/sparkcord/UPSTREAM" \
		"$DEV_DIR/install.sh" "$DEV_DIR/compose.server.yaml" "$REPO_DIR/sparkcord/UPDATE_SERVER.md" "$work/"
	echo "$version" >"$work/VERSION"
	find "$work" -name '*.map' -delete
	tar -C "$out" -czf "$out/sparkcord-server-$version.tar.gz" "sparkcord-server-$version"
	rm -rf "$work"
	ls -lh "$out"
}

cmd_build_assets() {
	echo "Building the web app (this compiles Rust/WASM and the SPA inside Docker)..."
	node "$REPO_DIR/sparkcord/dev/emulatorjs.mjs"
	node "$REPO_DIR/sparkcord/dev/ruffle.mjs"
	# A unique version per build makes browsers' service workers drop cached assets from
	# the previous build; reusing one version can mix old and new chunks and break startup.
	local version
	version="sparkcord-dev-$(git -C "$REPO_DIR" rev-parse --short HEAD 2>/dev/null || echo local)-$(date +%s)"
	# app-dist is the raw build output: skips brotli precompression (~2 min) and keeps
	# source maps. The app proxy serves uncompressed files when there's no .br sibling.
	docker build -f "$REPO_DIR/fluxer_app_proxy/Dockerfile" --target app-dist \
		--build-arg BUILD_VERSION="$version" -t "$ASSETS_IMAGE" "$REPO_DIR"
}

# Copies the WASM modules and generated sources that need Rust out of the Docker
# build, so the web app can be built on the host. Rerun after changing Rust code.
cmd_sync_wasm() {
	echo "Building the WASM modules in Docker and copying them to fluxer_app..."
	local image="sparkcord/app-build:tmp" cid
	docker build -q -f "$REPO_DIR/fluxer_app_proxy/Dockerfile" --target app-build 		--build-arg BUILD_VERSION="sparkcord-dev-wasm" -t "$image" "$REPO_DIR" >/dev/null
	cid="$(docker create "$image")"
	for path in pkgs/libfluxcore pkgs/libfluxwebp pkgs/markdown_parser src/features/theme/styles/generated 		src/features/ui/components/SVGMasks.tsx src/features/ui/constants/AvatarStatusGeometry.ts; do
		rm -rf "$REPO_DIR/fluxer_app/$path"
		docker cp -q "$cid:/usr/src/app/fluxer_app/$path" "$REPO_DIR/fluxer_app/$path"
	done
	docker rm "$cid" >/dev/null
	docker image rm "$image" >/dev/null
}

# Fast web-app iteration: rspack rebuilds fluxer_app/dist on the host when a file
# changes (~25 s), and the app proxy serves it directly. Refresh the browser to see
# changes. Ctrl+C stops watching and switches back to the image's built-in assets.
cmd_watch() {
	[ -f "$REPO_DIR/fluxer_app/pkgs/libfluxcore/libfluxcore.js" ] || cmd_sync_wasm
	node "$REPO_DIR/sparkcord/dev/emulatorjs.mjs"
	node "$REPO_DIR/sparkcord/dev/ruffle.mjs"
	(cd "$REPO_DIR/fluxer_app" && npx --no-install lingui compile --strict >/dev/null)
	local dist="$REPO_DIR/fluxer_app/dist" cid
	mkdir -p "$dist" "$SERVER_DIR"
	# Pictures the release keeps next to the web app. Each build empties dist, so they are
	# copied back in after it.
	local extra="$SERVER_DIR/static-extra"
	if [ ! -d "$extra/web" ]; then
		mkdir -p "$extra"
		cid="$(docker create "$IMAGE")"
		for path in emoji avatars badges web; do
			MSYS_NO_PATHCONV=1 docker cp -q "$cid:/opt/fluxer/current/app/static/$path" "$(native_path "$extra")/$path"
		done
		docker rm "$cid" >/dev/null
	fi
	trap 'rm -f "$SERVER_DIR/.watching"; echo; echo "Restoring the built-in web app..."; compose up -d fluxer' EXIT
	echo "Watching fluxer_app. The first build takes ~1.5 min; then refresh http://localhost:$PORT after each rebuild."
	cd "$REPO_DIR/fluxer_app"
	# The server ("rust" service) reads index.html once at startup, so restart it after every rebuild.
	BUILD_VERSION="sparkcord-watch-$(date +%s)" npx --no-install rspack build --mode production --watch -c "$DEV_DIR/rspack.watch.mjs" 2>&1 |
		while IFS= read -r line; do
			case "$line" in
				*"Conflicting order"* | *"│"* | *"├"* | *"╰"* | *"╭"*) ;;
				*"compiled"*)
					echo "$line"
					cp -r "$extra"/* "$dist"/
					# </dev/null: docker compose would otherwise read (and swallow) rspack's
					# output from this loop's stdin, ending the loop and the watch.
					if [ ! -f "$SERVER_DIR/.watching" ]; then
						touch "$SERVER_DIR/.watching"
						compose up -d --wait fluxer </dev/null >/dev/null 2>&1 && echo ">> Ready: refresh http://localhost:$PORT"
					else
						compose exec -T fluxer fluxerd ctl restart rust </dev/null >/dev/null 2>&1 && echo ">> Ready: refresh http://localhost:$PORT"
					fi
					;;
				*) echo "$line" ;;
			esac
		done
}

# Voice: LiveKit tells callers which address to send media to. By default it finds this
# machine's public address, which a local test setup can't reach, so calls never connect.
# Use this machine's own network address instead (refreshed on every `up`, unless
# SPARKCORD_VOICE_ADDRESS=keep is in server/compose.env because you set FLUXER_LIVEKIT_NODE_IP yourself).
lan_address() {
	if command -v ip >/dev/null 2>&1; then
		ip route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*//p' | head -n 1
	elif command -v powershell >/dev/null 2>&1; then
		powershell -NoProfile -Command "(Find-NetRoute -RemoteIPAddress 1.1.1.1 | Select-Object -First 1).IPAddress" 2>/dev/null | tr -d ''
	elif command -v ipconfig >/dev/null 2>&1; then
		ipconfig getifaddr en0 2>/dev/null
	fi
}

set_voice_address() {
	local env="$SERVER_DIR/fluxer.env" address
	[ "$(get_env "$ENV_FILE" SPARKCORD_VOICE_ADDRESS)" = keep ] && return 0
	address="$(lan_address || true)"
	[ -n "$address" ] || address=127.0.0.1
	set_env "$env" FLUXER_LIVEKIT_NODE_IP "$address"
	set_env "$env" FLUXER_LIVEKIT_USE_EXTERNAL_IP false
	echo "Voice calls use $address (this machine's network address)."
}

cmd_up() {
	cmd_setup
	set_voice_address
	compose up -d --build --wait
	echo
	echo "Sparkcord is running at http://localhost:$PORT"
	echo "First admin setup token (new servers): sparkcord/dev/dev.sh token"
}

cmd_clean() {
	compose down -v --remove-orphans || true
	docker image rm "$IMAGE" "$ASSETS_IMAGE" 2>/dev/null || true
	docker builder prune -f >/dev/null || true
	echo "Removed containers, volumes, Sparkcord images and build cache."
}

case "${1:-}" in
	build) cmd_build_assets && cmd_build_api ;;
	build-api) cmd_build_api ;;
	build-app) cmd_build_assets && cmd_build_image ;;
	watch) cmd_watch ;;
	sync-wasm) cmd_sync_wasm ;;
	bundle) cmd_bundle ;;
	theme-images) node "$DEV_DIR/theme-images.mjs" ;;
	up) cmd_up ;;
	down) compose down ;;
	logs) shift; compose logs -f --tail=100 "$@" ;;
	ctl) shift; compose exec -T fluxer fluxerd "$@" ;;
	ps) compose ps ;;
	token) compose exec -T fluxer fluxerd setup-token ;;
	clean) cmd_clean ;;
	*) sed -n '4,23p' "$0"; exit 1 ;;
esac
