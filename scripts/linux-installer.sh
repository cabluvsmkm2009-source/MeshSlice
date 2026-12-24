#!/bin/sh
# MeshSlice __VERSION__ installer for Linux x64.
# Usage: sh MeshSlice-__VERSION__-linux-x64.run [--uninstall]
set -eu
INSTALL_DIR="${MESHSLICE_INSTALL_DIR:-$HOME/.local/share/MeshSlice}"
BIN_DIR="$HOME/.local/bin"
APPS_DIR="$HOME/.local/share/applications"

if [ "${1:-}" = "--uninstall" ]; then
  rm -rf "$INSTALL_DIR"
  rm -f "$BIN_DIR/meshslice" "$APPS_DIR/meshslice.desktop"
  echo "MeshSlice removed."
  exit 0
fi

if [ -z "${MESHSLICE_INSTALL_DIR:-}" ] && [ -z "${HOME:-}" ]; then
  echo "HOME is not set." >&2
  exit 1
fi

ARCHIVE_LINE=$(awk '/^__ARCHIVE_BELOW__$/{print NR + 1; exit}' "$0")
mkdir -p "$INSTALL_DIR" "$BIN_DIR" "$APPS_DIR"
tail -n +"$ARCHIVE_LINE" "$0" | tar -xzf - -C "$INSTALL_DIR" --strip-components=1
chmod +x "$INSTALL_DIR/meshslice"

cat > "$BIN_DIR/meshslice" <<EOF
#!/bin/sh
exec "$INSTALL_DIR/meshslice" "\$@"
EOF
chmod +x "$BIN_DIR/meshslice"

cat > "$APPS_DIR/meshslice.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=MeshSlice
Comment=3D modeling and slicing
Exec="$INSTALL_DIR/meshslice" %U
Terminal=false
Categories=Graphics;3DGraphics;
EOF

if [ "$(id -u)" = "0" ]; then
  chown root:root "$INSTALL_DIR/chrome-sandbox" 2>/dev/null || true
  chmod 4755 "$INSTALL_DIR/chrome-sandbox" 2>/dev/null || true
fi

echo "MeshSlice __VERSION__ is installed in $INSTALL_DIR"
echo "Run it as: $BIN_DIR/meshslice"
echo "If Electron stops with a sandbox error, run:"
echo "  sudo chown root:root \"$INSTALL_DIR/chrome-sandbox\""
echo "  sudo chmod 4755 \"$INSTALL_DIR/chrome-sandbox\""
echo "  or start it with: \"$INSTALL_DIR/meshslice\" --no-sandbox"
exit 0
__ARCHIVE_BELOW__
