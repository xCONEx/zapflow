#!/bin/bash
# Gera ZapFlow.dmg com o app para macOS, com o Node embutido.
# Uso: npm run build && bash scripts/build-mac-dmg.sh [pasta-de-saida]
# Os dados ficam em ~/Library/Application Support/ZapFlow e sobrevivem às atualizações.
set -euo pipefail
export COPYFILE_DISABLE=1

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(cd "${1:-$ROOT/..}" && pwd)"
NODE_BIN="$(node -e 'process.stdout.write(process.execPath)')"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/zapflow-dmg.XXXXXX")" # disco interno: exFAT não preserva permissões
APP="$WORK/dmg/ZapFlow.app"
RES="$APP/Contents/Resources"
CODE="$RES/app"

[ -f "$ROOT/dist/index.html" ] || { echo "Rode 'npm run build' antes."; exit 1; }
mkdir -p "$APP/Contents/MacOS" "$CODE"

# Só o necessário para rodar. A pasta data/ (conversas e chaves) nunca entra no pacote.
for item in server dist public package.json LICENSE TERMOS-DE-USO.md; do
  rsync -a --exclude '._*' --exclude '.DS_Store' "$ROOT/$item" "$CODE/"
done
(cd "$ROOT" && npm ls --omit=dev --all --parseable 2>/dev/null) | tail -n +2 | while IFS= read -r dep; do
  rel="node_modules/${dep#*/node_modules/}" # não comparar com $ROOT: acentos podem vir codificados de outro jeito
  mkdir -p "$CODE/$rel"
  rsync -a --exclude '._*' --exclude '/node_modules' "$dep/" "$CODE/$rel/"
done

cp "$NODE_BIN" "$RES/node"
chmod 755 "$RES/node"
date +%Y%m%d%H%M%S > "$CODE/VERSION"

# Ícone
if qlmanage -t -s 1024 -o "$WORK" "$ROOT/docs/assets/zapflow-icon.svg" >/dev/null 2>&1; then
  mkdir "$WORK/icon.iconset"
  for s in 16 32 128 256 512; do
    sips -z $s $s "$WORK/zapflow-icon.svg.png" --out "$WORK/icon.iconset/icon_${s}x${s}.png" >/dev/null
    sips -z $((s * 2)) $((s * 2)) "$WORK/zapflow-icon.svg.png" --out "$WORK/icon.iconset/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$WORK/icon.iconset" -o "$RES/icon.icns"
fi

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>ZapFlow</string>
  <key>CFBundleIdentifier</key><string>local.zapflow.app</string>
  <key>CFBundleExecutable</key><string>ZapFlow</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
PLIST

cat > "$APP/Contents/MacOS/ZapFlow" <<'LAUNCHER'
#!/bin/bash
# Primeiro clique liga o ZapFlow e abre o navegador; clicar de novo permite encerrar.
RES="$(cd "$(dirname "$0")/../Resources" && pwd)"
HOME_DIR="$HOME/Library/Application Support/ZapFlow"
APP_DIR="$HOME_DIR/app"
PID_FILE="$HOME_DIR/server.pid"
LOG="$HOME_DIR/server.log"
PORT="${ZAPFLOW_PORT:-4180}"
URL="http://127.0.0.1:$PORT"
mkdir -p "$APP_DIR"

say_error() { osascript -e "display alert \"ZapFlow\" message \"$1\" as critical" >/dev/null; }
open_ui() { [ -n "${ZAPFLOW_NO_UI:-}" ] || open "$URL"; }
running() {
  [ -f "$PID_FILE" ] && ps -p "$(cat "$PID_FILE")" -o command= 2>/dev/null | grep -q "server/index.mjs"
}
stop_server() {
  kill "$(cat "$PID_FILE")" 2>/dev/null
  for _ in $(seq 1 50); do running || break; sleep 0.1; done
  rm -f "$PID_FILE"
}

NEW_VERSION="$(cat "$RES/app/VERSION")"
if [ "$NEW_VERSION" != "$(cat "$APP_DIR/VERSION" 2>/dev/null)" ]; then
  running && stop_server
  # Atualiza o código e preserva data/.
  rsync -a --delete --exclude '/data' "$RES/app/" "$APP_DIR/" || { say_error "Não foi possível instalar os arquivos."; exit 1; }
elif running; then
  CHOICE="$(osascript -e 'button returned of (display dialog "O ZapFlow está ligado." with title "ZapFlow" buttons {"Encerrar", "Abrir"} default button "Abrir")')"
  if [ "$CHOICE" = "Encerrar" ]; then stop_server; else open_ui; fi
  exit 0
fi

if curl -s -m 2 "$URL/api/health" >/dev/null; then
  say_error "A porta $PORT já está em uso. Feche o outro ZapFlow e tente de novo."
  exit 1
fi

cd "$APP_DIR" || exit 1
HOST="${HOST:-127.0.0.1}" PORT="$PORT" nohup "$RES/node" server/index.mjs >> "$LOG" 2>&1 &
echo $! > "$PID_FILE"
for _ in $(seq 1 100); do
  curl -s -m 1 "$URL/api/health" >/dev/null && { open_ui; exit 0; }
  sleep 0.2
done
say_error "O ZapFlow não iniciou. Veja o arquivo server.log em Application Support/ZapFlow."
exit 1
LAUNCHER
chmod 755 "$APP/Contents/MacOS/ZapFlow"

# Assinatura local (ad-hoc). Não substitui a notarização da Apple.
codesign --force --sign - "$RES/node" >/dev/null 2>&1
codesign --force --sign - "$APP"

ln -s /Applications "$WORK/dmg/Applications"
hdiutil create -quiet -ov -volname ZapFlow -srcfolder "$WORK/dmg" -format UDZO "$WORK/ZapFlow.dmg"
cp "$WORK/ZapFlow.dmg" "$OUT/ZapFlow.dmg"
echo "DMG: $OUT/ZapFlow.dmg"
echo "App de teste: $APP"
