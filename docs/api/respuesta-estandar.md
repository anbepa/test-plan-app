# Respuesta estándar de la API

**Revisado el 2026-12-24.** El detalle de cada ruta está en [`openapi.yaml`](openapi.yaml).

## 1. Cómo responde hoy cada grupo

Todas las rutas cuelgan de `/api`. «Sin token» es la petición sin `Authorization`; «token malo», con un token inválido o vencido.

| Grupo | Rutas | Error de la ruta | 401 sin token / token malo | 405 |
|---|---|---|---|---|
| IA | `deepseek-proxy`, `gemini-proxy` | `{ error, userMessage, technicalDetails? }`; los del proveedor agregan `timestamp` | `{ error: 'Unauthorized', userMessage: 'Sesión inválida o expirada. Inicia sesión nuevamente.' }` en los dos casos | `{ error: 'Método no permitido. Solo se aceptan peticiones POST.', userMessage: 'Método no permitido' }` |
| Copilot | `integrations/github-models/*` | `{ message }` (+ `debug` fuera de producción) | `{ message: 'No autorizado. Inicia sesión nuevamente.' }` / `{ message: 'Sesión inválida o expirada. Inicia sesión nuevamente.' }` | `{ message: 'Método no permitido.' }` |
| Azure: conexión e importación | `azure-devops/connections`, `connections/validate`, `work-items/import` | `{ message }`; PAT rechazado al importar: 424 `{ error, message, code }` | Igual que Copilot | Igual que Copilot |
| Azure: evidencias | `azure-devops/work-items/*` | `{ error }`, a veces con `code` (`NO_CONNECTION`, `MISSING_PROJECT_ID`); `risk-matrix` usa `{ message }` (501 con `code`); PAT rechazado: 424 `{ error, message, code }` | Igual que Copilot | Igual que Copilot |
| Agente de QA | `azure-devops/devops/*` | `{ message }`; sin conexión: 424 `{ message, code: 'NO_CONNECTION' }`; PAT rechazado: 424 `{ error, message, code }` | Igual que Copilot (también en rutas y métodos que no existen) | Igual que Copilot, después de validar la sesión |
| Lectura de código | `integrations/code-agent/*` | `{ message }`; PAT de Azure rechazado: 424 `{ message, code: 'AZURE_PAT_INVALID' }` | Igual que Copilot | Igual que Copilot |
| Serenity | `serenity-report-azure` | `{ error }`, con `code` en 404, 410 y 424; la consulta de estado responde 502 `{ status: 'error', message }` | `{ error }` con los mismos textos | `{ error: 'Method not allowed.' }` |

Otras diferencias:

- Copilot y la conexión de Azure responden 401 cuando GitHub o Azure rechazan el token del usuario; las demás rutas usan 424 para eso.
- Una ruta desconocida de Copilot responde 404 `{ message: 'Recurso de GitHub Models no encontrado.' }`, aun sin sesión.

## 2. Forma única para el backend futuro

```ts
{
  data: unknown;      // el resultado; null si hubo error
  status: string;     // nombre del código HTTP: OK, CREATED, BAD_REQUEST, UNAUTHORIZED, NOT_FOUND...
  message: string[];  // textos para el usuario; vacío si no hay nada que decir
  count?: number;     // solo en listas paginadas: total de elementos
  date: string;       // fecha y hora de la respuesta (ISO 8601)
}
```

El código HTTP de la respuesta sigue siendo el real; `status` repite su nombre.

Éxito (lista paginada):

```json
{
  "data": [{ "id": 123456, "title": "Plan de pruebas HU 12345" }],
  "status": "OK",
  "message": [],
  "count": 1,
  "date": "2026-12-24T17:00:00.000Z"
}
```

Error (HTTP 400):

```json
{
  "data": null,
  "status": "BAD_REQUEST",
  "message": ["El id debe ser numérico."],
  "date": "2026-12-24T17:00:00.000Z"
}
```

## 3. Reglas para rutas nuevas

1. Responden con la forma de la sección 2, también en los errores.
2. Usan solo `GET`, `POST` y `PUT`.
3. No dependen de cabeceras propias: lo que hoy va en `X-Code-Provider` va en la ruta, la query o el cuerpo.

## 4. Rutas actuales

No se cambian. Cuando llegue la migración, el adaptador del front traduce la respuesta de cada ruta a la forma nueva.
