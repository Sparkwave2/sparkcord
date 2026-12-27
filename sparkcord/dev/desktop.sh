#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Builds the Sparkcord desktop app (Electron) for this machine. The result is an
# unpacked app folder in fluxer_desktop/dist-electron/.
#
#   sparkcord/dev/desktop.sh                    release build: Fluxer + sparkcord.watermelon.quest
#   sparkcord/dev/desktop.sh --local            test build: also offers http://localhost:8090
#   sparkcord/dev/desktop.sh --shell-only [...] reuse the last web app build
#   sparkcord/dev/desktop.sh --package [...]    also make the files for the download page
#   sparkcord/dev/desktop.sh --install [...]    Linux: also install it for your user
#
# SPARKCORD_INSTANCE_URL overrides the main instance, SPARKCORD_LOCAL_URL the local one,
# SPARKCORD_DOWNLOAD_URL the download page (default https://watermelon.quest/sparkcord).
#
# The version comes from sparkcord/VERSION (or BUILD_VERSION). Raise it before a release:
# installed apps compare it with latest.json on the download page. --package writes
# Sparkcord-<version>-win-x64.zip (on Linux Sparkcord-<version>-linux-x64.AppImage and .tar.gz),
# latest.json and index.html to fluxer_desktop/dist-electron/release/; upload that
# folder's contents to the page. latest.json lists both downloads when both are there.
#
# Needs Node.js, Rust (with the MSVC tools on Windows) and the web app's WASM
# modules (dev.sh sync-wasm). Stop `dev.sh watch` first: both write fluxer_app/dist.
#
# Linux needs Node.js 26, rustup, clang, lld, pkg-config, rsync and the headers
# of PipeWire, libfido2 and libudev. On Arch and CachyOS:
#   sudo pacman -S --needed nodejs npm rustup clang lld pkgconf rsync pipewire libfido2
# It fetches the pnpm version from package.json and builds the WASM modules itself, so
# Docker isn't needed. When this folder is on a Windows disk (NTFS), it builds in a copy
# in ~/.cache/sparkcord-build (or SPARKCORD_BUILD_DIR) because node_modules can't be
# shared between the two systems; only files git knows about are copied, so `git add`
# new ones first.

set -euo pipefail

DEV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$DEV_DIR/../.." && pwd)"
SHELL_ONLY=false
LOCAL=false
PACKAGE=false
INSTALL=false
for arg in "$@"; do
	case "$arg" in
		--shell-only) SHELL_ONLY=true ;;
		--local) LOCAL=true ;;
		--package) PACKAGE=true ;;
		--install) INSTALL=true ;;
		*) echo "Unknown option: $arg" >&2; exit 1 ;;
	esac
done

LINUX=false
[ "$(uname -s)" = Linux ] && LINUX=true
if [ "$INSTALL" = true ] && [ "$LINUX" = false ]; then
	echo "--install is only for Linux." >&2
	exit 1
fi

# Where the finished downloads go: always the folder this script was started from.
RELEASE_DIR="${SPARKCORD_RELEASE_DIR:-$REPO_DIR/fluxer_desktop/dist-electron/release}"

# Copies the source to the Linux disk and continues there. Files that are gone from the
# source are removed from the copy; its node_modules and Rust builds stay for next time.
build_in_copy() {
	local copy="${SPARKCORD_BUILD_DIR:-$HOME/.cache/sparkcord-build}"
	local list="$copy/.sparkcord-files"
	echo ">> Copying the source to $copy..."
	mkdir -p "$copy"
	git -C "$REPO_DIR" ls-files | LC_ALL=C sort >"$list.new"
	if [ -f "$list" ]; then
		LC_ALL=C comm -23 "$list" "$list.new" | while IFS= read -r file; do rm -f -- "$copy/$file"; done
	fi
	rsync -a --ignore-missing-args --files-from="$list.new" "$REPO_DIR/" "$copy/"
	mv "$list.new" "$list"
	# Downloaded by emulatorjs.mjs and ruffle.mjs, and not in git.
	for folder in emulatorjs ruffle; do
		if [ -d "$REPO_DIR/fluxer_app/assets/assets/$folder" ]; then
			rsync -a "$REPO_DIR/fluxer_app/assets/assets/$folder/" "$copy/fluxer_app/assets/assets/$folder/"
		fi
	done
	SPARKCORD_IN_COPY=1 SPARKCORD_RELEASE_DIR="$RELEASE_DIR" exec bash "$copy/sparkcord/dev/desktop.sh" "$@"
}
if [ "$LINUX" = true ] && [ -z "${SPARKCORD_IN_COPY:-}" ]; then
	case "$(findmnt -n -o FSTYPE -T "$REPO_DIR")" in
		ntfs* | fuseblk | exfat | vfat) build_in_copy "$@" ;;
	esac
fi

export SPARKCORD_INSTANCE_URL="${SPARKCORD_INSTANCE_URL:-https://sparkcord.watermelon.quest}"
if [ "$LOCAL" = true ]; then
	export SPARKCORD_LOCAL_URL="${SPARKCORD_LOCAL_URL:-http://localhost:8090}"
else
	unset SPARKCORD_LOCAL_URL
fi
export BUILD_CHANNEL=development
export BUILD_VERSION="${BUILD_VERSION:-$(tr -d '[:space:]' <"$REPO_DIR/sparkcord/VERSION")}"
export SPARKCORD_DOWNLOAD_URL="${SPARKCORD_DOWNLOAD_URL:-https://watermelon.quest/sparkcord}"
export NODE_ENV=production
export ELECTRON_ARCH="${ELECTRON_ARCH:-x64}"
# No auto-updater: there is no Sparkcord update feed.
export FLUXER_OFFLINE=1

if [ -f "$DEV_DIR/server/.watching" ]; then
	echo "dev.sh watch is running. Stop it first." >&2
	exit 1
fi

if [ "$LINUX" = true ]; then
	# Fluxer's patched Electron only comes from its own release pipeline.
	export FLUXER_ALLOW_STOCK_ELECTRON=1
	echo ">> Installing the JavaScript packages..."
	cd "$REPO_DIR"
	# The build calls plain `pnpm`; give it the pinned version, whatever is installed.
	PNPM="$(node -p "require('./package.json').packageManager")"
	SHIMS="$(mktemp -d)"
	trap 'rm -rf "$SHIMS"' EXIT
	printf '#!/bin/sh\nexec npx -y %s "$@"\n' "$PNPM" >"$SHIMS/pnpm"
	chmod +x "$SHIMS/pnpm"
	export PATH="$SHIMS:$PATH"
	rustup target add wasm32-unknown-unknown
	NODE_ENV=development pnpm install --frozen-lockfile --filter 'fluxer_desktop...' --filter 'fluxer_app...'
fi

cd "$REPO_DIR/fluxer_app"
if [ "$SHELL_ONLY" = false ]; then
	if [ "$LINUX" = true ]; then
		pnpm codegen
	else
		[ -f pkgs/libfluxcore/libfluxcore.js ] || bash "$DEV_DIR/dev.sh" sync-wasm
	fi
	echo ">> Building the web app for desktop..."
	node "$DEV_DIR/emulatorjs.mjs"
	node "$DEV_DIR/ruffle.mjs"
	npx --no-install lingui compile --strict >/dev/null
	rm -rf dist
	FLUXER_DESKTOP_RENDERER=true npx --no-install rspack build --mode production
fi

cd "$REPO_DIR/fluxer_desktop"
echo ">> Building the desktop shell and its native modules..."
rm -rf dist/renderer
mkdir -p dist
cp -r "$REPO_DIR/fluxer_app/dist" dist/renderer
rm -f dist/renderer/sw.js dist/renderer/sw.js.map
node scripts/build.mjs --use-shared-renderer

echo ">> Packaging..."
npx --no-install electron-builder --config electron-builder.config.cjs --dir "--$ELECTRON_ARCH"
echo ">> Done: $REPO_DIR/fluxer_desktop/dist-electron"
ls dist-electron

if [ "$PACKAGE" = true ] && [ "$LINUX" = true ]; then
	echo ">> Making the AppImage..."
	# Made from the finished app folder. That leaves out Fluxer's glibc 2.35 check, which
	# only a build on an older system passes: this one runs on systems about as new as this.
	npx --no-install electron-builder --config electron-builder.config.cjs \
		--linux AppImage "--$ELECTRON_ARCH" --prepackaged dist-electron/linux-unpacked
	mkdir -p "$RELEASE_DIR"
	mv dist-electron/Sparkcord-*.AppImage "$RELEASE_DIR/Sparkcord-$BUILD_VERSION-linux-$ELECTRON_ARCH.AppImage"
fi

if [ "$LINUX" = true ]; then
	cp "$DEV_DIR/linux-install.sh" dist-electron/linux-unpacked/install.sh
	chmod 755 dist-electron/linux-unpacked/install.sh
fi

if [ "$PACKAGE" = true ] && [ "$LINUX" = true ]; then
	echo ">> Packaging for the download page..."
	mkdir -p "$RELEASE_DIR"
	# A folder named Sparkcord inside the archive, so it unpacks tidily. A Windows zip of
	# the same version that is already in the release folder is kept.
	tar -C dist-electron --owner=0 --group=0 --transform 's,^linux-unpacked,Sparkcord,S' \
		-czf "$RELEASE_DIR/Sparkcord-$BUILD_VERSION-linux-$ELECTRON_ARCH.tar.gz" linux-unpacked
	node "$DEV_DIR/release-files.mjs" "$RELEASE_DIR" "$BUILD_VERSION"
	echo ">> Upload the contents of $RELEASE_DIR to $SPARKCORD_DOWNLOAD_URL"
	ls -la "$RELEASE_DIR"
elif [ "$PACKAGE" = true ]; then
	echo ">> Packaging for the download page..."
	UNPACKED="$(find dist-electron -maxdepth 1 -type d -name '*unpacked' | head -n 1)"
	if [ -z "$UNPACKED" ]; then
		echo "No unpacked app folder found in dist-electron." >&2
		exit 1
	fi
	ZIP_NAME="Sparkcord-$BUILD_VERSION-win-$ELECTRON_ARCH.zip"
	mkdir -p "$RELEASE_DIR"
	# Older versions go; a Linux download of this version stays.
	find "$RELEASE_DIR" -maxdepth 1 -type f -name 'Sparkcord-*' ! -name "Sparkcord-$BUILD_VERSION-linux-*" -delete
	# A folder named Sparkcord inside the zip, so it unpacks tidily.
	rm -rf dist-electron/Sparkcord
	cp -r "$UNPACKED" dist-electron/Sparkcord
	(cd dist-electron && powershell.exe -NoProfile -Command "Compress-Archive -Path Sparkcord -DestinationPath 'release/$ZIP_NAME' -Force")
	rm -rf dist-electron/Sparkcord
	node "$DEV_DIR/release-files.mjs" "$RELEASE_DIR" "$BUILD_VERSION"
	echo ">> Upload the contents of $RELEASE_DIR to $SPARKCORD_DOWNLOAD_URL"
	ls -la "$RELEASE_DIR"
fi

if [ "$INSTALL" = true ]; then
	bash dist-electron/linux-unpacked/install.sh
fi
