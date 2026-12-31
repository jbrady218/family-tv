#!/bin/bash
# Family TV: puts your own home screen on a Vizio TV, from a Mac on the same Wi-Fi.
# Run it once. After that it runs by itself and updates itself.
REPO="${FAMILY_TV_REPO:-jbrady218/family-tv}"
D="$HOME/Library/Application Support/Family TV"; N="$D/node/bin/node"; P="$HOME/Library/LaunchAgents/family.tv.plist"
fail() { echo; echo "$1"; exit 1; }
mkdir -p "$D/photos" "$HOME/Library/LaunchAgents" && chmod 700 "$D"

if [ "$1" = "off" ]; then
  launchctl bootout "gui/$(id -u)/family.tv" 2>/dev/null; rm -f "$P"
  echo "Family TV is off. Your screens stay saved."; exit 0
fi
if [ ! -x "$N" ]; then
  echo "First time only: getting Node.js from nodejs.org..."
  case "$(uname -m)" in arm64) A=arm64;; *) A=x64;; esac
  B="https://nodejs.org/dist/latest-v22.x"
  L=$(curl -fsSL "$B/SHASUMS256.txt" | grep "darwin-$A.tar.gz\$") || fail "Could not reach nodejs.org. Check the Wi-Fi and try again."
  F=$(echo "$L" | awk '{print $2}'); T=$(mktemp -d)
  curl -f --progress-bar -L "$B/$F" -o "$T/$F" || fail "The download stopped. Try again."
  (cd "$T" && echo "$L" | shasum -a 256 -c - >/dev/null) || fail "The download was damaged. Try again."
  mkdir -p "$D/node" && tar -xzf "$T/$F" -C "$D/node" --strip-components 1; rm -rf "$T"
fi

echo "Getting Family TV..."
T=$(mktemp -d)
SHA=$(curl -fsSL -H "Accept: application/vnd.github.sha" "https://api.github.com/repos/$REPO/commits/main") || fail "Could not reach GitHub. Try again in a few minutes."
curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$SHA" | tar -xzf - -C "$T" --strip-components 1 && [ -f "$T/family-tv.js" ] || fail "The download stopped. Try again."
echo "$SHA" > "$T/version.txt"

# Stop any older copy, and keep the design and photos that came with it.
launchctl bootout "gui/$(id -u)/family.tv" 2>/dev/null; pkill -f "node family-tv.js" 2>/dev/null; sleep 1
if [ -f "$D/app/design.json" ]; then cp -n "$D/app/photos/"*.jpg "$D/photos/" 2>/dev/null; cp "$D/app/design.json" "$D/first.json"; fi
rm -rf "$D/app" "$D/app.prev" "$D/app.new" "$D/tries" "$D/bad.json"; mv "$T" "$D/app" || fail "Could not save it. Try again."

cat > "$D/run.sh" <<'RUN'
#!/bin/bash
# Starts Family TV. If a new version keeps failing to start, goes back to the one before it.
cd "$(dirname "$0")" || exit 1
n=$(cat tries 2>/dev/null || echo 0)
if [ "$n" -ge 4 ] && [ -d app.prev ]; then
  echo "{\"sha\":\"$(cat app/version.txt)\"}" > bad.json; rm -rf app; mv app.prev app; n=0
fi
echo $((n + 1)) > tries
cd app && exec caffeinate -s ../node/bin/node family-tv.js --background
RUN
chmod +x "$D/run.sh"
(cd "$D/app" && "$N" family-tv.js --setup </dev/tty) || exit 1

cat > "$P" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>family.tv</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>$D/run.sh</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer>
<key>StandardOutPath</key><string>$D/log.txt</string><key>StandardErrorPath</key><string>$D/log.txt</string>
</dict></plist>
PLIST
rm -f "$D/address.txt" "$D/log.txt"
launchctl bootstrap "gui/$(id -u)" "$P" 2>/dev/null || launchctl load "$P"
echo "Starting. If your Mac asks about the network, click Allow."
for i in $(seq 1 40); do [ -s "$D/address.txt" ] && break; sleep 1; done
[ -s "$D/address.txt" ] || fail "It did not start. Send a picture of this: $(tail -3 "$D/log.txt" 2>/dev/null)"
echo; echo "All set. You can close this window for good. Family TV runs by itself and updates itself."
