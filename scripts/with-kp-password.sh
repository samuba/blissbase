#!/usr/bin/env bash
# Ensure KeePass DB + KP_PASSWORD are available, then run the given command.
# Prefers existing KP_PASSWORD, then BLISSBASE_KEEPASS_KEY, else prompts (TTY only).
# If KP_DB_PATH is missing, downloads from BLISSBASE_KEEPASS_PATH (Dropbox share URL).
# E2E has no KeePass file (CI runners and Playwright workers). Env is already set.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
default_db="$ROOT/blissbase.kdbx"
# Resolve relative KP_DB_PATH against the repo root (not the caller's cwd).
if [[ -z "${KP_DB_PATH:-}" ]]; then
	export KP_DB_PATH="$default_db"
elif [[ "$KP_DB_PATH" != /* ]]; then
	export KP_DB_PATH="$ROOT/$KP_DB_PATH"
fi

if [[ ! -f "$KP_DB_PATH" ]]; then
	if [[ "${E2E_TEST:-}" == "true" ]]; then
		exec "$@"
	fi
	if [[ -z "${BLISSBASE_KEEPASS_PATH:-}" ]]; then
		echo "KeePass DB missing at $KP_DB_PATH and BLISSBASE_KEEPASS_PATH is unset." >&2
		exit 1
	fi

	url="$BLISSBASE_KEEPASS_PATH"
	# Dropbox share links need dl=1 for a direct file download.
	if [[ "$url" == *dl=0* ]]; then
		url="${url//dl=0/dl=1}"
	elif [[ "$url" != *dl=1* ]]; then
		if [[ "$url" == *\?* ]]; then
			url="${url}&dl=1"
		else
			url="${url}?dl=1"
		fi
	fi

	mkdir -p "$(dirname "$KP_DB_PATH")"
	echo "Downloading KeePass DB to $KP_DB_PATH…" >&2
	tmp="$(mktemp "${KP_DB_PATH}.XXXXXX")"
	# shellcheck disable=SC2064
	trap 'rm -f "$tmp"' EXIT
	curl -fsSL -o "$tmp" "$url"
	mv "$tmp" "$KP_DB_PATH"
	trap - EXIT
	chmod 600 "$KP_DB_PATH"
fi

if [[ -z "${KP_PASSWORD:-}" && -n "${BLISSBASE_KEEPASS_KEY:-}" ]]; then
	export KP_PASSWORD="$BLISSBASE_KEEPASS_KEY"
fi

if [[ -z "${KP_PASSWORD:-}" ]]; then
	if [[ "${E2E_TEST:-}" == "true" ]]; then
		exec "$@"
	fi
	if [[ ! -t 0 ]]; then
		echo "KP_PASSWORD is required (no TTY to prompt). Export BLISSBASE_KEEPASS_KEY or KP_PASSWORD." >&2
		exit 1
	fi
	read -r -s -p "KeePass master password: " KP_PASSWORD
	echo
	if [[ -z "${KP_PASSWORD}" ]]; then
		echo "Password required." >&2
		exit 1
	fi
	export KP_PASSWORD
fi

exec "$@"
