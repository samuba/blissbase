#!/usr/bin/env bash
# Ensure KP_PASSWORD is set, then run the given command.
# Prefers existing KP_PASSWORD, then BLISSBASE_KEEPASS_KEY, else prompts (TTY only).
# E2E has no KeePass file (CI runners and Playwright workers). Env is already set.
set -euo pipefail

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
