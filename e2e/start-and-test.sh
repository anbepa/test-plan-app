#!/usr/bin/env bash
# Levanta la API local y la app compilada, corre las pruebas E2E y apaga todo.
# Uso: bash e2e/start-and-test.sh        (desde la raíz del repo)
# Requiere: .env.local (lo crea copilot-setup-steps.yml), dist/ compilado,
#           y EVAL_USER / EVAL_PASSWORD en el entorno.
set -u
cd "$(dirname "$0")/.."

if [ ! -f dist/test-plan-app/browser/index.html ]; then
  echo "Compilando la app..."
  bash build-vercel.sh || exit 1
fi

npm run build:api || exit 1
PORT="${E2E_API_PORT:-3000}" node -r dotenv/config dist-api/server/index.js dotenv_config_path=.env.local > /tmp/e2e-api.log 2>&1 &
API_PID=$!
node e2e/serve.js > /tmp/e2e-web.log 2>&1 &
WEB_PID=$!
trap 'kill $API_PID $WEB_PID 2>/dev/null' EXIT

for i in $(seq 1 30); do
  curl -fs "http://localhost:${E2E_API_PORT:-3000}/health" >/dev/null &&
    curl -fs "http://localhost:${E2E_PORT:-4300}/" >/dev/null && break
  sleep 1
done

node e2e/contrato.js "http://localhost:${E2E_API_PORT:-3000}"
STATUS=$?
if [ $STATUS -eq 0 ]; then
  node e2e/run.js "http://localhost:${E2E_PORT:-4300}"
  STATUS=$?
fi
echo "Logs: /tmp/e2e-api.log y /tmp/e2e-web.log"
exit $STATUS
