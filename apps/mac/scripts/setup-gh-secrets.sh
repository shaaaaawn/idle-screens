#!/usr/bin/env bash
# Push macOS signing secrets to GitHub Actions (reads repo .env + Keychain / .secrets).
set -euo pipefail
# shellcheck disable=SC1091
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

load_mac_env
require_cmd gh
# The verify keychain is removed from the search list as well as the disk,
# even on an early exit.
VERIFY_KC=""
trap 'unset_sensitive_env; if [[ -n "${VERIFY_KC:-}" ]]; then security delete-keychain "$VERIFY_KC" 2>/dev/null || true; fi; rm -rf "${TMP:-}"' EXIT

P12_PASSWORD="${P12_PASSWORD:-${MACOS_CERTIFICATE_PWD:-}}"
: "${P12_PASSWORD:?Set P12_PASSWORD (or MACOS_CERTIFICATE_PWD) in $ENV_FILE}"
ASC_KEY_FILE="$(resolve_asc_key_path)"
if asc_key_partial; then
  echo "Set both ASC_KEY_ID and ASC_ISSUER in $ENV_FILE (or neither, to use APPLE_APP_PASSWORD)." >&2
  exit 1
fi
if asc_key_configured; then
  [[ -f "$ASC_KEY_FILE" ]] || {
    echo "ASC_KEY_ID=$ASC_KEY_ID but no API key at $ASC_KEY_FILE (set ASC_KEY_PATH)" >&2
    exit 1
  }
else
  : "${APPLE_ID:?Set APPLE_ID in $ENV_FILE}"
  : "${APPLE_TEAM_ID:?Set APPLE_TEAM_ID in $ENV_FILE}"
  : "${APPLE_APP_PASSWORD:?Set APPLE_APP_PASSWORD (or ASC_KEY_ID + ASC_ISSUER) in $ENV_FILE}"
fi

DEVELOPER_ID="$(resolve_developer_id)"

TMP="$(mktemp -d)"
P12="$TMP/cert.p12"

if [[ -n "$DEVELOPER_ID" ]] && security find-identity -v -p codesigning | grep -qF "$DEVELOPER_ID"; then
  export_p12_from_keychain "$DEVELOPER_ID" "$P12" "$P12_PASSWORD"
else
  KEY="$SECRETS_DIR/developer-id.key"
  CER="$(find_developer_id_cer || true)"
  if [[ -z "$CER" || ! -f "$KEY" ]]; then
    echo "No Developer ID Application identity in Keychain." >&2
    echo "Download the Developer ID Application cert and either:" >&2
    echo "  - double-click to install, or" >&2
    echo "  - set DEVELOPER_ID_CER=/path/to/cert.cer and re-run" >&2
    exit 1
  fi
  DEVELOPER_ID="$(developer_id_from_cer "$CER")"
  export_p12_from_cer "$KEY" "$CER" "$P12" "$P12_PASSWORD"
fi

# Prove the export imports before it goes anywhere: OpenSSL 3's default PKCS#12
# algorithms are rejected by `security import` ("MAC verification failed"), and
# a broken secret only shows up when Mac Release runs days later (2026-12-27).
VERIFY_KC="$TMP/verify.keychain-db"
security create-keychain -p verify "$VERIFY_KC"
security unlock-keychain -p verify "$VERIFY_KC"
# Keep `security import`'s stderr: its reason (a bad container, a keychain or
# permission problem) is worth more than the summary below.
if ! security import "$P12" -k "$VERIFY_KC" -P "$P12_PASSWORD" -T /usr/bin/codesign >/dev/null; then
  echo "The exported p12 does not import with its password — refusing to push it as MACOS_CERTIFICATE." >&2
  exit 1
fi
security delete-keychain "$VERIFY_KC" 2>/dev/null || true
VERIFY_KC=""

base64 < "$P12" | gh secret set MACOS_CERTIFICATE
gh secret set MACOS_CERTIFICATE_PWD --body "$P12_PASSWORD"
gh secret set MACOS_DEVELOPER_ID --body "$DEVELOPER_ID"
if [[ -n "${APPLE_ID:-}" ]]; then
  gh secret set APPLE_ID --body "$APPLE_ID"
fi
if [[ -n "${APPLE_TEAM_ID:-}" ]]; then
  gh secret set APPLE_TEAM_ID --body "$APPLE_TEAM_ID"
fi
if [[ -n "${APPLE_APP_PASSWORD:-}" ]]; then
  gh secret set APPLE_APP_PASSWORD --body "$APPLE_APP_PASSWORD"
fi
# App Store Connect API key: preferred notary auth (see lib.sh
# ensure_notary_profile — app-specific passwords die when the Apple ID
# password changes, and notarytool only notices at release time).
if asc_key_configured; then
  gh secret set ASC_KEY < "$ASC_KEY_FILE"
  gh secret set ASC_KEY_ID --body "$ASC_KEY_ID"
  gh secret set ASC_ISSUER --body "$ASC_ISSUER"
  echo "  ASC_KEY / ASC_KEY_ID / ASC_ISSUER set"
else
  # The release workflow picks API-key auth whenever the ASC_* trio exists, so
  # clear a stale trio when switching back to the app-specific password
  # (tolerate secrets that were never set).
  for name in ASC_KEY ASC_KEY_ID ASC_ISSUER; do
    if ! err="$(gh secret delete "$name" 2>&1)"; then
      # 404 = the secret was never set; anything else is a real failure.
      case "$err" in
        *"HTTP 404"*) ;;
        *) echo "Could not delete stale secret $name: $err" >&2; exit 1 ;;
      esac
    fi
  done
  if gh secret list | awk '{print $1}' | grep -qxE 'ASC_KEY|ASC_KEY_ID|ASC_ISSUER'; then
    echo "Stale ASC_* secrets still present after delete — CI would keep using the API key." >&2
    exit 1
  fi
  echo "  ASC_KEY / ASC_KEY_ID / ASC_ISSUER cleared (not configured locally)"
fi

echo "==> GitHub secrets updated"
gh secret list | grep -E 'MACOS_|APPLE_|ASC_'
