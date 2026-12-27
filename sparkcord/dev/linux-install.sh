#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Installs the Sparkcord desktop app for the current user (no root needed): the app goes
# to ~/.local/opt/sparkcord, with an app menu entry, icons and a `sparkcord` command in
# ~/.local/bin. Run it again from a newer download to update. desktop.sh puts this file
# in the app folder as install.sh.
#
#   ./install.sh              install or update
#   ./install.sh --uninstall  remove the app (settings and login are kept)

set -euo pipefail

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
TARGET="$HOME/.local/opt/sparkcord"
COMMAND="$HOME/.local/bin/sparkcord"
# The app looks for its menu entry under this name (DesktopIdentity.ts); Wayland screen
# sharing and global shortcuts use it to know which app is asking.
ENTRY="$DATA/applications/app.fluxer.FluxerDesktopDevelopment.desktop"
SIZES="16 24 32 48 64 128 256 512"

if [ -e "$TARGET" ] && [ ! -f "$TARGET/resources/app.asar" ]; then
	echo "$TARGET exists but isn't a Sparkcord install. Move it away first." >&2
	exit 1
fi
if [ "$SOURCE" = "$TARGET" ] && [ "${1:-}" != --uninstall ]; then
	echo "Run install.sh from the folder you downloaded, not from the installed app." >&2
	exit 1
fi
for exe in /proc/[0-9]*/exe; do
	if [ "$(readlink "$exe" 2>/dev/null)" = "$TARGET/sparkcord" ]; then
		echo "Sparkcord is running. Quit it first (also from the tray)." >&2
		exit 1
	fi
done

refresh_menu() {
	command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DATA/applications" || true
}

if [ "${1:-}" = --uninstall ]; then
	rm -rf "$TARGET"
	rm -f "$ENTRY"
	if [ -L "$COMMAND" ]; then rm -f "$COMMAND"; fi
	for size in $SIZES; do rm -f "$DATA/icons/hicolor/${size}x$size/apps/sparkcord.png"; done
	refresh_menu
	echo "Sparkcord was removed. Your settings are still in ~/.config/fluxerdevelopment-distro."
	exit 0
fi

mkdir -p "$(dirname "$TARGET")" "$(dirname "$COMMAND")" "$(dirname "$ENTRY")"
# Copy first and swap after, so a failed copy leaves the old version working.
rm -rf "$TARGET.new"
cp -r "$SOURCE" "$TARGET.new"
rm -rf "$TARGET"
mv "$TARGET.new" "$TARGET"

if [ -e "$COMMAND" ] && [ ! -L "$COMMAND" ]; then
	echo "Left $COMMAND alone: it isn't a link made by this script."
else
	ln -sfn "$TARGET/sparkcord" "$COMMAND"
fi
for size in $SIZES; do
	if [ -f "$TARGET/resources/icons/${size}x$size.png" ]; then
		install -Dm644 "$TARGET/resources/icons/${size}x$size.png" "$DATA/icons/hicolor/${size}x$size/apps/sparkcord.png"
	fi
done
cat >"$ENTRY" <<DESKTOP
[Desktop Entry]
Type=Application
Version=1.5
Name=Sparkcord
GenericName=Instant Messenger
Comment=Chat, voice and video with Sparkcord
Exec="$TARGET/sparkcord" %U
TryExec=$TARGET/sparkcord
Icon=sparkcord
Terminal=false
Categories=Network;InstantMessaging;Chat;
MimeType=x-scheme-handler/fluxer-development;
StartupWMClass=app.fluxer.FluxerDesktopDevelopment
StartupNotify=true
SingleMainWindow=true
DESKTOP
refresh_menu
echo "Sparkcord is installed. Open it from the app menu, or run: $COMMAND"
