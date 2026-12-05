#!/usr/bin/env bash
#
# Smoke test for the image set CI publishes (app + budget engine).
#
# Builds the app image from the root Dockerfile and, when this tree has one,
# the budget engine image from services/budget-engine. Runs them the way
# docs/runbooks/deploy.md says: the engine only on an internal Docker network
# with no host port, the app on that network plus the default bridge with its
# own port published so this script can drive it. Then opens
# /test-demo-budgets in a browser and checks the budgets overview and the
# over-budget email.
#
#   scripts/smoke-images.sh              expects a working engine (AC-5 to AC-9)
#   scripts/smoke-images.sh --no-engine  negative control (AC-8): no engine
#                                        container, expects engineAvailable false,
#                                        the unavailable banner and no email
#
# Env: SMOKE_APP_PORT (host port for the app, default 3000).
# Needs docker, curl, and `pnpm install` done (uses @playwright/test + chromium).
# Removes every container, network and image it creates. Not part of
# `pnpm run check`: it needs Docker and takes minutes.

set -euo pipefail

cd "$(dirname "$0")/.."

MODE=engine
for arg in "$@"; do
  case "$arg" in
    --no-engine) MODE=no-engine ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

PORT="${SMOKE_APP_PORT:-3000}"
ID="smoke-$$"
NET="$ID-net"
ENGINE="$ID-engine"
APP="$ID-app"
APP_IMAGE="proxet-app:$ID"
ENGINE_IMAGE="budget-engine:$ID"
FAILURES=0

cleanup() {
  docker rm -f "$APP" "$ENGINE" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  docker rmi -f "$APP_IMAGE" "$ENGINE_IMAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

check() { # check <name> <command...>: runs the command, records PASS/FAIL
  local name="$1"; shift
  if "$@"; then echo "PASS $name"; else echo "FAIL $name"; FAILURES=$((FAILURES + 1)); fi
}

echo "== build app image (root Dockerfile)"
docker build -q -t "$APP_IMAGE" . >/dev/null

HAS_ENGINE=0
if [ "$MODE" = engine ]; then
  if [ -f services/budget-engine/Dockerfile ]; then
    echo "== build engine image (services/budget-engine)"
    docker build -q -t "$ENGINE_IMAGE" services/budget-engine >/dev/null
    HAS_ENGINE=1
  else
    echo "== no services/budget-engine/Dockerfile: this tree ships no engine image"
  fi
fi

echo "== internal network $NET"
docker network create --internal "$NET" >/dev/null

if [ "$HAS_ENGINE" = 1 ]; then
  echo "== engine image checks"
  uid="$(docker run --rm --entrypoint id "$ENGINE_IMAGE" -u)"
  user="$(docker inspect -f '{{.Config.User}}' "$ENGINE_IMAGE")"
  echo "uid=$uid Config.User=$user"
  check "AC-3 non-root uid" test "$uid" != 0
  check "AC-3 Config.User set, not root" bash -c '[ -n "$1" ] && [ "$1" != root ] && [ "$1" != 0 ]' _ "$user"
  check "AC-4 runtime deps import" docker run --rm --entrypoint python "$ENGINE_IMAGE" -c "import fastapi, pydantic, uvicorn"
  check "AC-4 no pytest" bash -c "! docker run --rm --entrypoint python $ENGINE_IMAGE -c 'import pytest' 2>/dev/null"
  check "AC-4 no hypothesis" bash -c "! docker run --rm --entrypoint python $ENGINE_IMAGE -c 'import hypothesis' 2>/dev/null"
  check "AC-4 no ruff" bash -c "! docker run --rm --entrypoint sh $ENGINE_IMAGE -c 'command -v ruff'"
  check "AC-4 no tests or caches" docker run --rm --entrypoint sh "$ENGINE_IMAGE" -c \
    'test ! -e /app/tests && test ! -e /app/.pytest_cache && test ! -e /app/.hypothesis && test ! -e /app/.venv/bin/pytest'

  echo "== engine container $ENGINE (alias engine, internal network only, no -p)"
  docker run -d --name "$ENGINE" --network "$NET" --network-alias engine "$ENGINE_IMAGE" >/dev/null
  status=""
  for _ in $(seq 1 30); do
    status="$(docker run --rm --network "$NET" --entrypoint python "$ENGINE_IMAGE" -c \
      "import urllib.request; print(urllib.request.urlopen('http://engine:8001/health').status)" 2>/dev/null || true)"
    [ "$status" = 200 ] && break
    sleep 1
  done
  echo "health from the private network: ${status:-no answer}"
  check "AC-5 /health on the private network is 200" test "$status" = 200

  ports="$(docker port "$ENGINE")"
  bindings="$(docker inspect -f '{{json .HostConfig.PortBindings}}' "$ENGINE")"
  networks="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$ENGINE")"
  echo "docker port: '${ports}'  PortBindings: $bindings  networks: $networks"
  check "AC-9 docker port prints nothing" test -z "$ports"
  check "AC-9 no port bindings" bash -c '[ "$1" = "{}" ] || [ "$1" = null ]' _ "$bindings"
  check "AC-9 only the internal network" test "$networks" = "$NET "
  check "AC-9 host cannot reach 127.0.0.1:8001" bash -c '! curl -s --max-time 2 http://127.0.0.1:8001/health >/dev/null'
fi

echo "== app container $APP (default bridge + $NET, -p 127.0.0.1:$PORT:3000)"
docker create --name "$APP" -p "127.0.0.1:$PORT:3000" \
  -e TEST_MODE=1 \
  -e SESSION_SECRET="smoke-test-session-secret-$(date +%s)-0123456789abcdef" \
  -e BUDGET_ENGINE_URL=http://engine:8001 \
  "$APP_IMAGE" >/dev/null
docker network connect "$NET" "$APP"
docker start "$APP" >/dev/null
for _ in $(seq 1 60); do
  curl -sf --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null && break
  sleep 1
done
curl -sf --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null || {
  echo "app did not become healthy"; docker logs "$APP" | tail -40; exit 1;
}

echo "== browser: /test-demo-budgets"
overview="$(SMOKE_BASE="http://127.0.0.1:$PORT" node --input-type=module - <<'JS'
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";

const base = process.env.SMOKE_BASE;
const banner = JSON.parse(readFileSync("messages/en.json", "utf8")).budgets_engine_unavailable;
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const seen = new Promise((resolve) => {
    page.on("response", async (response) => {
      if (!response.url().includes("_serverFn")) return;
      const body = await response.text().catch(() => "");
      if (body.includes("engineAvailable")) resolve(body);
    });
  });
  await page.goto(`${base}/test-demo-budgets`);
  const body = await Promise.race([
    seen,
    new Promise((_, reject) => setTimeout(() => reject(new Error("no overview response")), 30000)),
  ]);
  await page.getByRole("cell", { name: "Groceries" }).first().waitFor();
  // The server-function body is seroval JSON. Decode the node types the
  // overview uses: 0 number, 1 string, 2 constant, 9 array, 10 object.
  const CONSTANTS = { 0: null, 1: undefined, 2: true, 3: false };
  const decode = (n) => {
    if (!n || typeof n !== "object") return n;
    switch (n.t) {
      case 0: return n.s;
      case 1: return n.s;
      case 2: return CONSTANTS[n.s];
      case 9: return n.a.map(decode);
      case 10:
      case 11: return Object.fromEntries(n.p.k.map((k, i) => [k, decode(n.p.v[i])]));
      default: return { unsupported: n.t };
    }
  };
  const raw = decode(JSON.parse(body));
  const find = (node) => {
    if (node && typeof node === "object") {
      if ("engineAvailable" in node && "budgets" in node) return node;
      for (const value of Object.values(node)) {
        const hit = find(value);
        if (hit) return hit;
      }
    }
    return null;
  };
  const overview = find(raw);
  const bannerVisible = await page
    .getByRole("status")
    .filter({ hasText: banner })
    .isVisible();
  console.log(JSON.stringify({ overview, rawIfUnparsed: overview ? undefined : body, bannerVisible }));
} finally {
  await browser.close();
}
JS
)"
echo "$overview"

emails="$(curl -sf "http://127.0.0.1:$PORT/test-emails")"
over="$(node -e '
  const { emails } = JSON.parse(process.argv[1]);
  console.log(emails.filter((e) => /You went over your Groceries budget/.test(e.subject)).length);
' "$emails")"
echo "captured emails: $(node -e 'console.log(JSON.parse(process.argv[1]).emails.map((e) => e.subject).join(" | ") || "none")' "$emails")"

if [ "$MODE" = engine ]; then
  check "AC-6 overview: engine available with expected figures" node -e '
    const { overview: o, bannerVisible } = JSON.parse(process.argv[1]);
    const by = Object.fromEntries((o?.budgets ?? []).map((b) => [b.categoryName, b]));
    const g = by.Groceries, t = by.Transport, e = by.Entertainment;
    process.exit(o?.engineAvailable === true &&
      g?.spentMinor === 53000 && g?.remainingMinor === -3000 && g?.status === "over" &&
      t?.remainingMinor === 28000 && t?.status === "within" &&
      e?.spentMinor === 0 && bannerVisible === false ? 0 : 1);
  ' "$overview"
  check "AC-7 exactly one Groceries over-budget email" test "$over" = 1
else
  check "AC-8 overview: engine unavailable, figures null, banner visible" node -e '
    const { overview: o, bannerVisible } = JSON.parse(process.argv[1]);
    process.exit(o?.engineAvailable === false && bannerVisible === true &&
      (o.budgets ?? []).every((b) => b.spentMinor === null) ? 0 : 1);
  ' "$overview"
  check "AC-8 no over-budget email" test "$over" = 0
fi

if [ "$FAILURES" -gt 0 ]; then
  echo "SMOKE FAILED ($FAILURES check(s))"
  exit 1
fi
echo "SMOKE PASSED ($MODE)"
