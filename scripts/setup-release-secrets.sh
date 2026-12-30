#!/bin/bash
# One-time setup for the Release workflow. Run on your Mac from the repo root:
#   bash scripts/setup-release-secrets.sh
# Needs the GitHub CLI (`brew install gh`, then `gh auth login`).
# Sets the repo secrets the workflow reads, on King of Cowneck and Sandbar (repo: lost-kitties) in one go
# (the Apple key and certificate are the same ones Counters and Chill Flight use).
# Values go straight from this machine to GitHub; nothing is written to disk.
set -euo pipefail

REPOS="${REPOS:-jimmyorr/kid jimmyorr/lost-kitties}"

ask_file() { # prompt, var
  local path
  read -r -e -p "$1: " path
  path="${path/#\~/$HOME}"
  [ -f "$path" ] || { echo "Not found: $path"; exit 1; }
  printf -v "$2" '%s' "$path"
}
ask_secret() { # prompt, var
  local value
  read -r -s -p "$1: " value; echo
  printf -v "$2" '%s' "$value"
}
set_secret() { # name, value
  local repo
  for repo in $REPOS; do printf '%s' "$2" | gh secret set "$1" --repo "$repo"; done
}

echo "== Apple: App Store Connect API key (Users and Access > Integrations > Team keys, Admin role) =="
read -r -p "Key ID: " ASC_KEY_ID
read -r -p "Issuer ID: " ASC_ISSUER_ID
ask_file "Path to the AuthKey_XXXX.p8 file" ASC_P8
set_secret ASC_KEY_ID "$ASC_KEY_ID"
set_secret ASC_ISSUER_ID "$ASC_ISSUER_ID"
set_secret ASC_KEY_P8 "$(cat "$ASC_P8")"

echo
echo "== Apple: distribution certificate (Keychain Access > Apple Distribution cert > Export as .p12) =="
ask_file "Path to the .p12 file" P12
ask_secret "Password you gave the .p12" P12_PASSWORD
set_secret IOS_DIST_CERT_P12_BASE64 "$(base64 < "$P12")"
set_secret IOS_DIST_CERT_PASSWORD "$P12_PASSWORD"

echo
echo "== Gemini API key for release notes (https://aistudio.google.com/apikey; Enter to skip) =="
ask_secret "Gemini API key" GEMINI_KEY
if [ -n "$GEMINI_KEY" ]; then set_secret GEMINI_API_KEY "$GEMINI_KEY"; fi

echo
for repo in $REPOS; do echo "Secrets now on $repo:"; gh secret list --repo "$repo"; done
