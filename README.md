# Test Plan App

Aplicación de QA: genera planes, escenarios y matrices de riesgo con IA a partir de una HU, registra ejecuciones con evidencias y tiene un Agente de QA que consulta y actualiza la app y Azure DevOps.

## Tecnología

- **Pantallas:** Angular 20, TypeScript y SCSS.
- **API:** funciones de Vercel en `api/`.
- **Datos y sesión:** Supabase.
- **Agentes:** LangGraph.js.

## Requisitos

- Node.js 22 (`^20.19`, `^22.12` o `>=24`)
- npm

## Inicio rápido

1. Instala las dependencias: `npm ci`
2. Copia `.env.example` como `.env.local` y pon tus valores.
3. Levanta la app: `npm start`

La app queda en http://localhost:4200 y la API local en http://localhost:3000.

## Comandos

| Comando | Qué hace |
|---|---|
| `npm start` | API local y aplicación |
| `npm run start:api` | Solo la API local: compila `server/` y `api/` en `dist-api/` y la levanta |
| `npm run build` | Compila para producción |
| `npm run test:ci` | Pruebas unitarias con cobertura |
| `npm run lint` | Revisa las reglas de código |
| `npm run check:api` | Revisa los tipos de la API |
| `npm run format` | Aplica el formato |

Otras pruebas: aceptación con servicios simulados en `deployment/`, recorrido real en [e2e/README.md](e2e/README.md) y evaluación de los agentes en `tools/`.

## Carpetas

| Carpeta | Contenido |
|---|---|
| `src/app/domain` | Modelos, contratos (`*Gateway`) y casos de uso |
| `src/app/infrastructure` | Supabase, integraciones y exportación de archivos |
| `src/app/modules` | Pantallas, cada una con sus rutas |
| `src/app/core` | IA y agentes, sesión, HTTP, configuración y estructura general |
| `src/app/shared`, `src/app/ui` | Piezas reutilizables |
| `api` | Funciones de Vercel: rutas, reglas (`_usecases`) y acceso a Supabase (`_adapters`) |
| `server`, `Dockerfile` | Las mismas funciones de `api/` como servicio de Node, en local o en Docker |
| `db`, `supabase` | Base de datos: migraciones y preparación de PostgreSQL |
| `deployment`, `e2e`, `tools` | Pruebas de aceptación, recorrido real y evaluación de los agentes |
| `scripts/azure-pipeline` | Tarea del pipeline de Azure que arma el reporte Serenity |
| `docs` | Documentación |

## Despliegue

Vercel publica `main` en producción y crea una vista previa por cada rama. Variables que necesita: `SUPABASE_URL`, `SUPABASE_KEY` y `SUPABASE_SERVICE_KEY`. Opcionales: `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_COPILOT_ENGINE` y las de Azure (`AZURE_*`).

GitHub Copilot funciona con su SDK oficial dentro de `api/integrations/github-models`. Cada usuario lo autoriza con su cuenta en la OAuth App «Test plan» y gasta su propia suscripción. Con `GITHUB_COPILOT_ENGINE=direct` se vuelve a la conexión directa, que solo acepta el Client ID de VS Code en `GITHUB_OAUTH_CLIENT_ID`.

En cada pull request a `main` corren en GitHub el lint, los tipos, las pruebas unitarias, la compilación y la aceptación.

## Documentación

- [Agente de QA](docs/agente-qa-plan.md) y [agente HU](docs/agente-hu-langgraph.md)
- [Calidad del código](docs/calidad-codigo.md)
- [Preparación de la migración](docs/plan-preparacion-migracion.md) e [inventario](docs/migracion/inventario.md)
- [Contrato de la API](docs/api/openapi.yaml), [respuesta estándar](docs/api/respuesta-estandar.md) y [datos que pasarán por el back](docs/api/datos-futuros.md)
- [Cambios](CHANGELOG.md)
