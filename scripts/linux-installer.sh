#!/bin/sh
# MeshSlice Studio __VERSION__ installer for Linux x64.
# Usage: sh MeshSlice-__VERSION__-linux-x64.run [--uninstall]
set -eu
INSTALL_DIR="${MESHSLICE_INSTALL_DIR:-$HOME/.local/share/MeshSlice}"
BIN_DIR="$HOME/.local/bin"
APPS_DIR="$HOME/.local/share/applications"
ICON_STATE="$INSTALL_DIR/.desktop-icon"

# Desktop folder for the optional desktop icon (localized desktops use another name).
DESKTOP_DIR=""
if command -v xdg-user-dir >/dev/null 2>&1; then
  DESKTOP_DIR=$(xdg-user-dir DESKTOP 2>/dev/null || true)
fi
if [ -z "$DESKTOP_DIR" ] || [ "$DESKTOP_DIR" = "$HOME" ]; then
  DESKTOP_DIR="$HOME/Desktop"
fi
DESKTOP_FILE="$DESKTOP_DIR/meshslice.desktop"

# Desktop icon from an earlier install (the desktop folder may have changed since then).
OLD_DESKTOP_FILE=""
if [ -f "$ICON_STATE" ]; then
  OLD_DESKTOP_FILE=$(cat "$ICON_STATE" 2>/dev/null || true)
fi

ARCHIVE_LINE=$(awk '/^__ARCHIVE_BELOW__$/{print NR + 1; exit}' "$0")

if [ "${1:-}" = "--uninstall" ]; then
  if [ -n "$OLD_DESKTOP_FILE" ]; then rm -f "$OLD_DESKTOP_FILE"; fi
  # Only what this file put there. The folder can hold files of the person too.
  tail -n +"$ARCHIVE_LINE" "$0" | tar -tzf - | cut -d/ -f2 | sort -u | while IFS= read -r ENTRY; do
    case "$ENTRY" in
      "" | . | ..) ;;
      *) rm -rf "${INSTALL_DIR:?}/$ENTRY" ;;
    esac
  done
  rm -f "$ICON_STATE"
  rmdir "$INSTALL_DIR" 2>/dev/null || true
  rm -f "$BIN_DIR/meshslice" "$APPS_DIR/meshslice.desktop" "$DESKTOP_FILE"
  echo "MeshSlice Studio removed."
  exit 0
fi

if [ -z "${MESHSLICE_INSTALL_DIR:-}" ] && [ -z "${HOME:-}" ]; then
  echo "HOME is not set." >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR" "$BIN_DIR" "$APPS_DIR"
tail -n +"$ARCHIVE_LINE" "$0" | tar -xzf - -C "$INSTALL_DIR" --strip-components=1
chmod +x "$INSTALL_DIR/meshslice"

cat > "$BIN_DIR/meshslice" <<INNER
#!/bin/sh
exec "$INSTALL_DIR/meshslice" "\$@"
INNER
chmod +x "$BIN_DIR/meshslice"

# The applications-menu entry is always added (the Linux start menu entry).
cat > "$APPS_DIR/meshslice.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=MeshSlice Studio
Comment=3D modeling and slicing
Exec="$INSTALL_DIR/meshslice" %U
Icon=$INSTALL_DIR/resources/app/dist-electron/icon.png
Terminal=false
Categories=Graphics;3DGraphics;
DESKTOP

# Ask about a desktop icon. Without a terminal to ask in (for example an automatic update
# or output sent to a file) an existing desktop icon is kept where it is, and a new one is
# not added.
if [ -t 0 ] && [ -t 1 ]; then
  printf 'Add a MeshSlice Studio icon to your desktop? [Y/n] '
  ANSWER=""
  read -r ANSWER || ANSWER=""
  case "$ANSWER" in
    [Nn]*) WANT_DESKTOP=0 ;;
    *) WANT_DESKTOP=1 ;;
  esac
elif [ -n "$OLD_DESKTOP_FILE" ] && [ -f "$OLD_DESKTOP_FILE" ]; then
  WANT_DESKTOP=1
  DESKTOP_FILE="$OLD_DESKTOP_FILE"
elif [ -f "$DESKTOP_FILE" ]; then
  WANT_DESKTOP=1
else
  WANT_DESKTOP=0
fi

if [ "$WANT_DESKTOP" = "1" ]; then
  if mkdir -p "$(dirname "$DESKTOP_FILE")" 2>/dev/null && cp "$APPS_DIR/meshslice.desktop" "$DESKTOP_FILE" 2>/dev/null; then
    chmod +x "$DESKTOP_FILE" 2>/dev/null || true
    # GNOME asks to trust a launcher on the desktop. Mark it trusted when gio can.
    if command -v gio >/dev/null 2>&1; then
      gio set "$DESKTOP_FILE" metadata::trusted true 2>/dev/null || true
    fi
    if [ -n "$OLD_DESKTOP_FILE" ] && [ "$OLD_DESKTOP_FILE" != "$DESKTOP_FILE" ]; then
      rm -f "$OLD_DESKTOP_FILE"
    fi
    printf '%s\n' "$DESKTOP_FILE" > "$ICON_STATE"
    echo "Desktop icon added: $DESKTOP_FILE"
  else
    echo "Could not add the desktop icon in $DESKTOP_DIR."
  fi
else
  rm -f "$DESKTOP_FILE"
  if [ -n "$OLD_DESKTOP_FILE" ] && [ "$OLD_DESKTOP_FILE" != "$DESKTOP_FILE" ]; then
    rm -f "$OLD_DESKTOP_FILE"
  fi
  rm -f "$ICON_STATE"
fi

if [ "$(id -u)" = "0" ]; then
  chown root:root "$INSTALL_DIR/chrome-sandbox" 2>/dev/null || true
  chmod 4755 "$INSTALL_DIR/chrome-sandbox" 2>/dev/null || true
fi

echo "MeshSlice Studio __VERSION__ is installed in $INSTALL_DIR"
echo "Run it as: $BIN_DIR/meshslice"
echo "If Electron stops with a sandbox error, run:"
echo "  sudo chown root:root \"$INSTALL_DIR/chrome-sandbox\""
echo "  sudo chmod 4755 \"$INSTALL_DIR/chrome-sandbox\""
echo "  or start it with: \"$INSTALL_DIR/meshslice\" --no-sandbox"
exit 0
__ARCHIVE_BELOW__
