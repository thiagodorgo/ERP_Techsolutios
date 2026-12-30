#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
exec node --import tsx scripts/legacy-import/rehearsal.ts "$@"
