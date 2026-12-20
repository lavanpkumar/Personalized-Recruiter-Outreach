#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
pnpm install --frozen-lockfile
# Reconcile the merged API contract and rebuild referenced TypeScript libraries
# before restarting services. Leaf checks can otherwise read stale declarations.
pnpm --filter @workspace/api-spec run codegen
pnpm --filter @workspace/db run push
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/outreach-web run typecheck
# A merged lockfile may change React or its renderer. Do not reuse prebundles
# from a different dependency graph when the managed Vite workflow restarts.
rm -rf artifacts/outreach-web/node_modules/.vite
