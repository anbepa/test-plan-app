# Pruebas E2E de las fases 0 a 3

Prueban en un navegador **headless** (sin ventana) que login, planes, corridas, configuración y el agente QA sigan funcionando, y que las llamadas a `/api` lleven token.

## Cómo las corre el agente de GitHub Copilot

1. **Variables (una sola vez):** en GitHub → el repo → **Settings → Environments → New environment** con el nombre exacto `copilot`. Ahí se crean:

   | Nombre | Tipo | Valor |
   |---|---|---|
   | `SUPABASE_URL` | Variable | URL del proyecto Supabase |
   | `SUPABASE_KEY` | Secret | Llave **anon** (nunca la service_role) |
   | `DEEPSEEK_API_KEY` | Secret | Llave de DeepSeek |
   | `DEEPSEEK_MODEL` | Variable (opcional) | `deepseek-flash` |
   | `EVAL_USER` | Secret | Usuario **exclusivo de pruebas** |
   | `EVAL_PASSWORD` | Secret | Su contraseña |

   La lista completa, con lo que **no** hace falta, está en `.env.e2e.example`.
2. **Firewall de Copilot:** en **Settings → Copilot → Coding agent**, agrega a la lista permitida el host de Supabase (`<proyecto>.supabase.co`) y `api.deepseek.com`.
3. **Ambiente:** `.github/workflows/copilot-setup-steps.yml` se ejecuta solo antes de que el agente empiece. Instala dependencias y Chromium, crea `.env.local` y compila la app.
4. **Prueba:** el agente ejecuta `bash e2e/start-and-test.sh`. Compila y levanta la API local (`npm run build:api`, `dist-api/server/index.js`) y la app (`e2e/serve.js`), corre `e2e/contrato.js` y `e2e/run.js` y apaga todo. Sale con código 1 si algo falla.

## En tu máquina

```bash
cp .env.e2e.example .env.local      # y llénalo
npm ci && npm install --no-save playwright@1.49.1 && npx playwright install chromium
EVAL_USER=... EVAL_PASSWORD=... bash e2e/start-and-test.sh
```

Probar el front de la rama (compilado en local) contra el backend de un preview ya desplegado, sin llaves de IA locales:

```bash
SUPABASE_URL=... SUPABASE_KEY=... bash build-vercel.sh
NODE_USE_ENV_PROXY=1 E2E_API_UPSTREAM=https://<preview>.vercel.app node e2e/serve.js &
EVAL_USER=... EVAL_PASSWORD=... node e2e/run.js http://localhost:4300
```

Contra un preview ya desplegado (sin levantar nada local):

```bash
EVAL_USER=... EVAL_PASSWORD=... node e2e/run.js https://<preview>.vercel.app
```

## Qué verifica

| Fase | Verificación |
|---|---|
| F2 | Sin sesión, una ruta protegida manda a `/auth`; el login funciona; la sesión se mantiene al recargar; con sesión, `/auth` no se muestra |
| F1 | Ver planes, Corridas, Ejecución manual, Configuración y Generar cargan sin errores de Supabase ni de JavaScript; se abre un plan (si el usuario tiene) |
| F1 | El agente QA guarda la conversación y se puede borrar (la prueba borra lo que crea) |
| F3 | El agente QA llama al proxy de IA, con `Authorization`, sin error; todas las llamadas a `/api` llevan `Authorization`; ninguna da 5xx |

## Línea base (antes de la Fase 3)

Contra el preview del 2026-12-21: **16/18 OK**. Fallan, como se espera, las 2 verificaciones de `Authorization` en `/api/deepseek-proxy`: hoy esa llamada sale **sin token** (`deepseek-client.service.ts` usa `fetch` directo). La Fase 3 (`ownApiFetch`) las debe dejar en OK. Después de cada fase, el resultado debe ser **igual o mejor** que esta línea base.

## Resultado tras las fases 0 a 3 (2026-12-21)

**18/18 OK** (front de la rama + backend del preview). Además, con un plan temporal del usuario de pruebas, las pantallas del plan (lista, detalle, vista previa, escenarios, secciones generales y riesgos) muestran **exactamente el mismo texto** que antes de las fases.

## Reglas

- Solo con un usuario **de pruebas**. La prueba crea una conversación marcada `[E2E] <fecha>` y la borra al final.
- No usa Azure, GitHub ni la llave service_role.
- Nunca pongas valores reales en `.env.e2e.example` ni en el repo: van en el environment `copilot` o en tu `.env.local`, que está en `.gitignore`.
