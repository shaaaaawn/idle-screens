#!/usr/bin/env bash
# Shared helpers for macOS sign / notarize scripts.
# Secrets belong in repo-root .env (gitignored) or Keychain — never in this file.
set -euo pipefail

MAC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$MAC_DIR/../.." && pwd)"
SECRETS_DIR="$MAC_DIR/.secrets"
ENV_FILE="$REPO_ROOT/.env"
DEFAULT_NOTARY_PROFILE="idle-notary"

# Vars that may hold secrets after load_mac_env.
SENSITIVE_ENV_VARS=(
  APPLE_APP_PASSWORD
  P12_PASSWORD
  MACOS_CERTIFICATE_PWD
  MACOS_CERTIFICATE
  CLOUDFLARE_TOKEN
)

load_mac_env() {
  if [[ -f "$ENV_FILE" ]]; then
    set -a
    # shellcheck disable=SC1090
    source "$ENV_FILE"
    set +a
  fi
}

unset_sensitive_env() {
  local var
  for var in "${SENSITIVE_ENV_VARS[@]}"; do
    unset "$var" 2>/dev/null || true
  done
}

require_cmd() {
  local cmd="$1"
  command -v "$cmd" >/dev/null 2>&1 || {
    echo "Missing required command: $cmd" >&2
    exit 1
  }
}

resolve_developer_id() {
  if [[ -n "${DEVELOPER_ID:-}" ]]; then
    printf '%s\n' "$DEVELOPER_ID"
    return 0
  fi
  if [[ -n "${MACOS_DEVELOPER_ID:-}" ]]; then
    printf '%s\n' "$MACOS_DEVELOPER_ID"
    return 0
  fi
  security find-identity -v -p codesigning \
    | awk -F'"' '/Developer ID Application/ { print $2; exit }'
}

asc_key_configured() {
  [[ -n "${ASC_KEY_ID:-}" && -n "${ASC_ISSUER:-}" ]]
}

# Only one of ASC_KEY_ID / ASC_ISSUER set: a typo, not a choice of auth method.
asc_key_partial() {
  [[ -n "${ASC_KEY_ID:-}" || -n "${ASC_ISSUER:-}" ]] && ! asc_key_configured
}

resolve_notary_profile() {
  # A lone ASC_KEY_ID / ASC_ISSUER is a typo, not a choice of auth method:
  # silently treating it as "no API key" would notarize with a stale password.
  if asc_key_partial; then
    echo "Set both ASC_KEY_ID and ASC_ISSUER in $ENV_FILE (or neither, for the app-specific password)." >&2
    return 1
  fi
  # API-key auth gets its own profile name: notarytool keeps every credential
  # stored for a profile under one keychain account, and a leftover app-specific
  # password item keeps winning the lookup (401) even after the API key is
  # stored (2026-12-31). The key id is part of the name so rotating ASC_KEY_ID
  # stores fresh credentials instead of reusing the old key's profile.
  if [[ -n "${NOTARY_PROFILE:-}" ]]; then
    if asc_key_configured && [[ "$NOTARY_PROFILE" == "$DEFAULT_NOTARY_PROFILE" ]]; then
      echo "Warning: NOTARY_PROFILE=$NOTARY_PROFILE with API-key auth reuses the" >&2
      echo "  profile that may hold a stale app-specific password (401)." >&2
      echo "  Unset it, or set it to a different name." >&2
    fi
    printf '%s\n' "$NOTARY_PROFILE"
  elif asc_key_configured; then
    printf '%s\n' "${DEFAULT_NOTARY_PROFILE}-asc-${ASC_KEY_ID}"
  else
    printf '%s\n' "$DEFAULT_NOTARY_PROFILE"
  fi
}

notary_profile_exists() {
  local profile="$1"
  xcrun notarytool history --keychain-profile "$profile" >/dev/null 2>&1
}

resolve_asc_key_path() {
  local path="${ASC_KEY_PATH:-}"
  if [[ -z "$path" && -n "${ASC_KEY_ID:-}" ]]; then
    path="$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8"
  fi
  printf '%s\n' "$path"
}

ensure_notary_profile() {
  local profile asc_key
  if asc_key_partial; then
    echo "Set both ASC_KEY_ID and ASC_ISSUER in $ENV_FILE (or neither, for the app-specific password)." >&2
    return 1
  fi
  profile="$(resolve_notary_profile)"
  if notary_profile_exists "$profile"; then
    echo "==> Notary profile '$profile' already in Keychain"
    return 0
  fi

  # An App Store Connect API key beats an app-specific password: Apple revokes
  # every app-specific password when the Apple ID password changes, and
  # notarytool only finds out at release time (2026-12-31: 401). A configured
  # key whose .p8 is missing is an error, not a reason to fall back: storing a
  # password under the API profile would make the early return above keep
  # using it after the key is restored.
  if asc_key_configured; then
    asc_key="$(resolve_asc_key_path)"
    if [[ ! -f "$asc_key" ]]; then
      echo "ASC_KEY_ID=$ASC_KEY_ID but no API key at $asc_key (set ASC_KEY_PATH)" >&2
      return 1
    fi
    echo "==> Storing notary credentials as '$profile' (API key $ASC_KEY_ID)"
    xcrun notarytool store-credentials "$profile" \
      --key "$asc_key" \
      --key-id "$ASC_KEY_ID" \
      --issuer "$ASC_ISSUER"
    return 0
  fi

  : "${APPLE_ID:?Set APPLE_ID in $ENV_FILE}"
  : "${APPLE_TEAM_ID:?Set APPLE_TEAM_ID in $ENV_FILE}"

  echo "==> Storing notary credentials as '$profile'"
  if [[ -n "${APPLE_APP_PASSWORD:-}" ]]; then
    xcrun notarytool store-credentials "$profile" \
      --apple-id "$APPLE_ID" \
      --team-id "$APPLE_TEAM_ID" \
      --password "$APPLE_APP_PASSWORD"
  elif [[ -t 0 ]]; then
    # Avoid putting the app-specific password on the command line when possible.
    xcrun notarytool store-credentials "$profile" \
      --apple-id "$APPLE_ID" \
      --team-id "$APPLE_TEAM_ID"
  else
    echo "Set APPLE_APP_PASSWORD in $ENV_FILE or run interactively." >&2
    return 1
  fi
}

require_developer_id() {
  local id
  id="$(resolve_developer_id)"
  if [[ -z "$id" ]]; then
    echo "No Developer ID Application identity found." >&2
    echo "Install the cert from Apple Developer portal, or set DEVELOPER_ID in $ENV_FILE." >&2
    exit 1
  fi
  printf '%s\n' "$id"
}

find_developer_id_cer() {
  local explicit="${DEVELOPER_ID_CER:-}"
  if [[ -n "$explicit" && -f "$explicit" ]]; then
    printf '%s\n' "$explicit"
    return 0
  fi
  find "$HOME/Downloads" -maxdepth 1 -name '*.cer' -print0 2>/dev/null \
    | xargs -0 -I{} sh -c '
        openssl x509 -in "$1" -inform DER -noout -subject 2>/dev/null \
          | grep -q "Developer ID Application" && echo "$1"
      ' _ {} \
    | head -1
}

# The codesign identity (the certificate's commonName) from a DER or PEM .cer.
# -nameopt multiline rather than scraping the subject line: OpenSSL 3 prints it
# comma-separated and LibreSSL slash-separated (/UID=.../CN=.../OU=...), where
# a comma-bounded match cuts the name shorter and codesign then finds no such
# identity.
developer_id_from_cer() {
  local cer="$1" subject
  # bash 3.2 (macOS) treats an empty array as unbound under set -u, so branch
  # rather than passing an optional -inform flag.
  # utf8,-esc_msb: -nameopt multiline turns on esc_msb, which would print a
  # non-ASCII name as \C3\A9 and push an identity codesign cannot find.
  if openssl x509 -in "$cer" -noout >/dev/null 2>&1; then
    subject="$(openssl x509 -in "$cer" -noout -subject -nameopt multiline,utf8,-esc_msb 2>/dev/null)"
  else
    subject="$(openssl x509 -in "$cer" -inform DER -noout -subject -nameopt multiline,utf8,-esc_msb 2>/dev/null)"
  fi
  printf '%s\n' "$subject" | sed -n 's/^ *commonName *= //p' | head -1
}

export_p12_from_keychain() {
  local identity="$1" out="$2" password="$3"
  security export -k login.keychain-db -t identities -f pkcs12 -P "$password" \
    -o "$out" "$identity"
}

export_p12_from_cer() {
  local key="$1" cer="$2" out="$3" password="$4"
  # OpenSSL 3's default PKCS#12 algorithms (AES-256/PBKDF2-SHA256) are rejected
  # by macOS `security import` with "MAC verification failed during PKCS12
  # import (wrong password?)" even with the right password — which is how the
  # MACOS_CERTIFICATE secret broke Mac Release (run 52171176315, 2026-12-27).
  # -legacy asks for the older (3DES/RC2) container that imports cleanly with
  # the same password. Only OpenSSL 3 has that option: macOS's bundled LibreSSL
  # aborts on an unknown flag, and its own default is already that container.
  # Use env: so the password is not passed on the openssl command line.
  local legacy="" cert="$cer" pem=""
  # OpenSSL 3 reads the DER .cer Apple hands out directly; LibreSSL's pkcs12
  # reads PEM only, so convert first when the file is not already PEM.
  if ! openssl x509 -in "$cer" -noout >/dev/null 2>&1; then
    pem="$(mktemp "${TMPDIR:-/tmp}/idle-cert.XXXXXX")"
    if ! openssl x509 -in "$cer" -inform DER -out "$pem" >/dev/null 2>&1; then
      rm -f "$pem"
      echo "Cannot read $cer as a certificate (DER or PEM)." >&2
      return 1
    fi
    cert="$pem"
  fi
  if { openssl pkcs12 -export -help 2>&1 || true; } | grep -q -- '-legacy'; then
    legacy="-legacy"
  fi
  local rc=0
  OPENSSL_P12_PASSWORD="$password" \
    openssl pkcs12 -export ${legacy:+"$legacy"} -out "$out" -inkey "$key" -in "$cert" \
      -passout env:OPENSSL_P12_PASSWORD || rc=$?
  unset OPENSSL_P12_PASSWORD
  if [[ -n "$pem" ]]; then rm -f "$pem"; fi
  return $rc
}
