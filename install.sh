#!/bin/bash
# Paste into Terminal: curl -fsSL https://iamroger.space/work/group-four/install.sh | bash
set -euo pipefail

DEST="${HOME}/Library/Application Support/Group Four"
EXT="${DEST}/extension"
STAGE="$(mktemp -d)"
trap 'rm -rf "${STAGE}"' EXIT

echo "Downloading Group Four…"
curl -fsSL "https://github.com/RizzyRoger/Group-4/archive/refs/heads/main.tar.gz" -o "${STAGE}/src.tar.gz"
tar -xzf "${STAGE}/src.tar.gz" -C "${STAGE}"
MANIFEST="$(find "${STAGE}" -name manifest.json -print -quit)"
if [[ -z "${MANIFEST}" ]]; then
  echo "The download did not include manifest.json."
  exit 1
fi
SRC="$(dirname "${MANIFEST}")"
rm -rf "${EXT}"
mkdir -p "${EXT}"
cp -R "${SRC}/." "${EXT}/"

CHROME="/Applications/Google Chrome.app"
if [[ ! -d "${CHROME}" ]]; then
  echo "Google Chrome is not installed."
  open "https://www.google.com/chrome/"
  exit 1
fi

if pgrep -x "Google Chrome" >/dev/null; then
  open -a "Google Chrome" "chrome://extensions"
  open "${EXT}"
  osascript <<APPLESCRIPT
display dialog "Group Four is downloaded. Chrome was already open, so it could not load the extension by itself.

In the Extensions tab, turn on Developer mode at the top right, click Load unpacked, and choose the Group Four folder that just opened in Finder." buttons {"OK"} default button 1 with title "Install Group Four"
APPLESCRIPT
  exit 0
fi

open -na "Google Chrome" --args --load-extension="${EXT}"
osascript <<APPLESCRIPT
display dialog "Group Four should now be in Chrome. Click its toolbar icon to group the tabs in this window.

If the icon is missing, quit Chrome completely and run the install command again." buttons {"OK"} default button 1 with title "Install Group Four"
APPLESCRIPT
