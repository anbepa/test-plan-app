# Evaluación del agente de la HU

Preguntas reales sobre la HU 8104789 (carga masiva de cambio de comisión) con lo que la respuesta debe contener. Sirve para medir si el agente mejora o empeora después de cada cambio (prompt, herramientas, modelo).

```bash
EVAL_USER=<usuario> EVAL_PASSWORD=<contraseña> node tools/hu-agent-eval/run.js https://<despliegue> [--deep] [--only Q01,Q05] [--out resultado.json]
```

- Usa el proveedor de IA que tenga activo el usuario (DeepSeek o GitHub Models).
- Cada pregunta va en una conversación limpia del plan de prueba (`planUserStoryId`). Lo aprendido del código (hechos) se conserva entre preguntas.
- Las propuestas de cambio a la matriz se descartan: no modifica escenarios.
- Tipos de pregunta:
  - **código:** datos que solo están en el código;
  - **matriz:** escenarios;
  - **honestidad:** debe decir que no lo encontró;
  - **razonamiento:** debe notar una contradicción con el escenario;
  - **crud:** debe proponer, no guardar, y pedir confirmación al eliminar;
  - **formato:** el diagrama y la tabla se deben ver dibujados (`expect.elements`), y en modo rápido no debe saludar ni meter relleno.
- Las respuestas esperadas salen de lo verificado en el código de la HU en diciembre de 2026. Si el código cambia, hay que actualizar `questions.json`.
