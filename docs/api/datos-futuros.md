# Operaciones de datos futuras

> Operaciones que el navegador hace hoy directamente contra Supabase (tablas, vistas, rpc y Storage), a través de los contratos de `domain/models/*/gateway` y sus adaptadores en `infrastructure/driven-adapters/supabase`. Cuando el back pase al servicio Java, todas irán por el back: se cambia el adaptador Supabase por uno HTTP, sin tocar pantallas.

| Operación | Tabla o función | Lectura o escritura | Riesgo si falla |
| --- | --- | --- | --- |
| **`TestPlanGateway`** (planes de prueba) | | | |
| `getCellName` | `test_plans` (`cell_name`) | Lectura | El refinador no muestra la célula del plan. |
| `setCellName` | `test_plans` (`cell_name`) | Escritura | Se pierde el cambio de célula del plan. |
| `saveComplete` | rpc `save_complete_test_plan` | Escritura | El plan generado no se guarda con sus HU y casos. |
| `searchForPicker` | `test_plans`, `user_stories` (conteo de `test_cases`) | Lectura | El selector de planes de "Nueva ejecución" queda vacío. |
| `listHeaders` | vista `v_test_plan_summary` | Lectura | No se listan los planes; la pantalla queda vacía. |
| `getHeaderById` | vista `v_test_plan_summary` | Lectura | No se refresca la cabecera del plan en el listado ni en la vista de escenarios. |
| `getById` | `test_plans` con `user_stories`, `test_cases`, `test_case_steps` | Lectura | No se abre el plan con sus HU y casos. |
| `update` | `test_plans` | Escritura | El usuario pierde el plan editado. |
| `delete` | `test_plans` | Escritura | El plan no se borra y sigue en la lista. |
| `getRiskStrategy` | `test_plan_risk_strategies` | Lectura | No se muestra la estrategia de riesgos del plan. |
| `upsertRiskStrategy` | `test_plan_risk_strategies` | Escritura | Se pierde la estrategia de riesgos editada. |
| **`UserStoryGateway`** (HU, casos y pasos) | | | |
| `findWithTestCases` | `user_stories` con `test_cases`, `test_case_steps` | Lectura | No se cargan los escenarios de la HU en la vista de escenarios ni en el refinador. |
| `create` | `user_stories` | Escritura | La HU nueva no se crea en el plan. |
| `updateMetadata` | `user_stories` | Escritura | Se pierden los datos editados de la HU. |
| `saveScenariosSafe` | rpc `save_hu_scenarios_safe` | Escritura | No se guardan los escenarios de la HU. |
| `customIds` | `user_stories` (`custom_id`) | Lectura | Los Test Runs muestran el uuid en lugar del número de la HU. |
| `getWithTestCases` | `user_stories` con `test_cases`, `test_case_steps` | Lectura | No se carga la HU con sus casos (visor, ejecución y sincronización). |
| `updateRefinement` | `user_stories` | Escritura | Se pierden el contexto y la técnica de refinamiento. |
| `syncPlanUserStories` | `user_stories`, `test_cases`, `test_case_steps` | Escritura | Las HU del plan quedan a medias (borradas o sin insertar): no hay transacción. |
| `syncTestCases` | `test_cases`, `test_case_steps` | Lectura y escritura | Los casos de la HU quedan a medias; se pueden perder pasos. |
| `deleteTestCases` | `test_cases`, `test_case_steps` | Lectura y escritura | Los casos no se borran o quedan sin pasos. |
| `saveTestCase` | `test_cases`, `test_case_steps` | Lectura y escritura | Se pierde el caso editado; si falla a medias, quedan pasos duplicados. |
| **`TestRunGateway`** (Test Runs) | | | |
| `listByUser` | `test_runs` | Lectura | No se listan los Test Runs. |
| `create` | `test_runs` | Escritura | El Test Run no se crea. |
| `delete` | `test_runs` | Escritura | El Test Run no se borra. |
| `findExecutionId` | `test_runs` (`execution_id`) | Lectura | No se abre la ejecución ligada al Test Run. |
| `linkExecution` | `test_runs` | Escritura | El Test Run queda sin su ejecución y no muestra avance. |
| `updateProgress` | `test_runs` | Escritura | El Test Run muestra estado y avance desactualizados. |
| **`ExecutionRecordsGateway`** (ejecuciones) | | | |
| `listByUser` | `plan_executions` | Lectura | No se listan las ejecuciones. |
| `listSummaries` | `plan_executions` (estados desde `execution_data`) | Lectura | No se ve el avance de las ejecuciones en las listas. |
| `get` | `plan_executions` | Lectura | No se abre la ejecución. |
| `upsert` | `plan_executions` | Escritura | Se pierden los resultados registrados en la ejecución. |
| `delete` | `plan_executions` | Escritura | La ejecución no se borra. |
| **`EvidenceStorageGateway`** (evidencias) | | | |
| `upload` | bucket `execution-evidence` | Escritura | La evidencia no se sube. |
| `remove` | bucket `execution-evidence` | Escritura | Quedan evidencias huérfanas en el bucket. |
| `download` | bucket `execution-evidence` | Lectura | No se ven ni se descargan las evidencias. |
| `list` | bucket `execution-evidence` | Lectura | No se listan las evidencias de la ejecución. |
| **`SerenityResultsGateway`** (reporte Serenity) | | | |
| `latest` | `serenity_report_results` | Lectura | No se muestra el último reporte generado. |
| `findById` | `serenity_report_results` | Lectura | No se actualiza el estado del reporte en curso. |
| `remove` | `serenity_report_results` | Escritura | El reporte sigue en el historial. |
| `uploadBundle` | bucket `execution-evidence` | Escritura | No se puede generar el reporte. |
| `listBundles` | bucket `execution-evidence` | Lectura | No se limpian los bundles viejos. |
| `removeBundles` | bucket `execution-evidence` | Escritura | Se acumulan bundles viejos en el bucket. |
| **`QaAgentConversationGateway`** (Agente de QA) | | | |
| `list` | `qa_agent_conversations` | Lectura | No se lista el historial de conversaciones. |
| `get` | `qa_agent_conversations` | Lectura | No se abre la conversación. |
| `create` | `qa_agent_conversations` | Escritura | No se puede iniciar una conversación nueva. |
| `save` | `qa_agent_conversations` | Escritura | Se pierden los mensajes y el contexto de la conversación. |
| `remove` | `qa_agent_conversations` | Escritura | La conversación no se borra. |
| `recordPending` | `qa_agent_actions` | Escritura | Las acciones propuestas quedan sin auditoría (el chat sigue). |
| `recordDecisions` | `qa_agent_actions` | Escritura | No queda registro de qué se aprobó o rechazó (el chat sigue). |
| `recordOutcome` | `qa_agent_actions` | Escritura | No queda registro del resultado de la acción (el chat sigue). |
| `expirePending` | `qa_agent_actions` | Escritura | Quedan como pendientes acciones que ya no aplican. |
| **`HuAgentMemoryGateway`** (memoria del agente de la HU) | | | |
| `findByKeys` | `hu_agent_memory` | Lectura | El agente de la HU arranca sin su contexto técnico ni mensajes guardados. |
| `upsert` | `hu_agent_memory` | Escritura | La memoria del agente no se guarda y se pierde al recargar. |
| **`AgentPromptsGateway`** (prompts de los agentes) | | | |
| `get` | `hu_agent_prompts` | Lectura | No se cargan los prompts personalizados del agente. |
| `save` | `hu_agent_prompts` | Lectura y escritura | Se pierden los prompts editados. |
| `remove` | `hu_agent_prompts` | Lectura y escritura | No se restablecen los prompts por defecto. |
| **`UserSettingsGateway`** (configuración por usuario) | | | |
| `getRiskMatrix` | `user_general_sections` (`risk_matrix`) | Lectura | No se carga la matriz de riesgos del usuario. |
| `saveRiskMatrix` | `user_general_sections` (`risk_matrix`) | Escritura | Se pierde la matriz de riesgos configurada. |
| `getGeneralSections` | `user_general_sections` | Lectura | No se cargan el repositorio, el equipo ni la plantilla de título. |
| `saveGeneralSections` | `user_general_sections` | Escritura | Se pierden las secciones generales editadas. |
| `getCells` | `user_cell_lists` | Lectura | No se carga la lista de células del usuario. |
| `saveCells` | `user_cell_lists` | Escritura | Se pierde la lista de células editada. |
| `removeCells` | `user_cell_lists` | Escritura | La lista de células no se restablece. |
| **`AuthGateway`** (solo rpc de datos) | | | |
| `emailByUsername` | rpc `get_email_by_username` | Lectura | No se puede iniciar sesión con nombre de usuario. |
| `isUsernameAvailable` | rpc `is_username_available` | Lectura | Hoy nadie la llama; si se usa, el registro no valida el nombre de usuario. |

## Notas

- **Fuera de alcance:** la identidad se queda en el navegador. `AuthGateway` usa `supabase.auth` para `getSession`, `refreshSession`, `getUser`, `signInWithPassword`, `signUp`, `signOut` y `onAuthStateChange`; se cambia con el proveedor de identidad, no con el back. `TestPlanGateway.isReady()` solo revisa la configuración y no llama a Supabase.
- **No van a Supabase:** `WorkItemGateway`, `RiskMatrixGateway` y `SerenityReportGateway` llaman por HTTP a `/api`, y `ScenarioExportGateway` genera los archivos en el navegador. `SerenityReportGateway` guarda sus datos con `SerenityResultsGateway`, que sí está en la tabla.
- **Filtro por usuario:** varias consultas no filtran por `user_id` (p. ej. `getCellName`, `findWithTestCases`, `findExecutionId`, `findById`, las de conversaciones por `id`, `findByKeys`, `getRiskMatrix`) y dependen de RLS. El back debe aplicar ese filtro con el usuario del token.
- **Varias llamadas sin transacción:** `syncPlanUserStories`, `syncTestCases`, `deleteTestCases`, `saveTestCase` y `save`/`remove` de `AgentPromptsGateway` hacen varias consultas seguidas. En el back conviene una sola transacción por operación.
