# Pruebas funcionales del Agente de QA

Recorre en un despliegue real (vista previa o producción) los casos de uso del Agente de QA:

| Id | Caso |
|----|------|
| S1 | Plan de pruebas desde una HU con contexto de código + criterios; aprobar los escenarios en la tarjeta |
| S2 | Agregar otra HU (solo criterios) al plan creado |
| S3 | CRUD de la HU del plan: leer, editar un CP, agregar un CP, quitar una HU (doble confirmación) y verificar |
| S4 | Azure: contenido de una HU |
| S5 | Azure: búsqueda abierta (WIQL) |
| S6 | Azure: historial y comentarios (API general) |
| S7 | Azure: comentar pide aprobación (la prueba la **rechaza**: no escribe en Azure) |
| S8 | Pipeline: a partir de la URL, revisar la última ejecución, explicar el fallo y proponer mejoras (solo lectura, no lanza el pipeline) |

```bash
EVAL_USER=usuario EVAL_PASSWORD=... node tools/qa-agent-eval/run.js https://<preview>.vercel.app --out qa-eval.json
# solo algunos escenarios
EVAL_USER=... EVAL_PASSWORD=... node tools/qa-agent-eval/run.js <url> --only S4,S8
```

- Las credenciales van solo en variables de entorno; nunca en archivos.
- S1–S3 crean un plan de pruebas de prueba en la app (con el usuario de la prueba): bórralo al terminar.
- Las escrituras en Azure se rechazan siempre en la tarjeta.
- Los datos (HU, URL del pipeline) están en `scenarios.json` → `vars`.
