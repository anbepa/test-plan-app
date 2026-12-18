/** Textos de la pantalla "Agente de QA" (un solo lugar, en español). */
export const QA_AGENT_TEXTS = {
  title: 'Agente de QA',
  subtitle: 'Pregunta por tus planes de prueba, work items y Test Plans de Azure, o el código de una HU.',
  readOnlyNote: 'Por ahora el agente solo consulta: no crea ni modifica nada.',
  newConversation: 'Nueva conversación',
  conversations: 'Conversaciones',
  noConversations: 'Aún no tienes conversaciones.',
  deleteConversation: 'Eliminar conversación',
  confirmDelete: '¿Eliminar esta conversación? No se puede deshacer.',
  loadingList: 'Cargando conversaciones…',
  loadingConversation: 'Cargando la conversación…',
  placeholder: 'Escribe tu pedido… (Enter envía, Shift+Enter salto de línea, Esc detiene)',
  inputLabel: 'Pedido para el Agente de QA',
  emptyTitle: '¿En qué te ayudo?',
  emptyHint: 'Ejemplos:',
  examples: [
    '¿Qué planes tengo de la HU 8104789?',
    'Muéstrame el Test Plan 12345 de Azure con sus suites',
    '¿Qué valida el CP2 del plan de la HU 8104789?',
  ],
  domainsLabel: 'Herramientas',
  errors: {
    list: 'No se pudieron cargar las conversaciones.',
    open: 'No se pudo abrir la conversación.',
    save: 'La respuesta no se pudo guardar en el historial.',
    delete: 'No se pudo eliminar la conversación.',
    run: 'El agente no pudo responder.',
  },
  progress: {
    start: 'Pensando…',
  },
} as const;

export const QA_DOMAIN_LABELS: Record<string, string> = {
  azure: 'Azure DevOps',
  plan: 'Planes de la app',
  codigo: 'Código',
};
