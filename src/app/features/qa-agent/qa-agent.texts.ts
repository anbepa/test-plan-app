/** Textos de la pantalla "Agente de QA" (un solo lugar, en español). */
export const QA_AGENT_TEXTS = {
  title: 'Agente de QA',
  subtitle: 'Pregunta por tus planes de prueba, work items y Test Plans de Azure, o el código de una HU.',
  approvalNote: 'Antes de crear o cambiar algo, te pide aprobación aquí en el chat.',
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
    'Crea un Test Plan para la HU 8104789 y agrega su link a la HU',
  ],
  domainsLabel: 'Herramientas',
  actionsLabel: 'Acciones del agente',
  errors: {
    list: 'No se pudieron cargar las conversaciones.',
    open: 'No se pudo abrir la conversación.',
    save: 'La respuesta no se pudo guardar en el historial.',
    delete: 'No se pudo eliminar la conversación.',
    run: 'El agente no pudo responder.',
    resume: 'No se pudieron ejecutar las acciones.',
  },
  approval: {
    title: 'Aprobación requerida',
    hint: 'El agente quiere hacer estos cambios. Nada se ejecuta hasta que confirmes.',
    write: 'Escritura',
    danger: 'Peligrosa',
    approve: 'Aprobar',
    reject: 'Rechazar',
    edit: 'Editar',
    doneEditing: 'Listo',
    decisionFor: 'Decisión para',
    confirmDanger: 'Confirmo que quiero ejecutar esta acción peligrosa.',
    needsConfirmation: 'Falta la segunda confirmación de una acción peligrosa.',
    rejectAll: 'Rechazar todo',
    submitNone: 'Confirmar (no ejecutar nada)',
    submit: (approved: number, total: number) =>
      approved === total
        ? `Aprobar ${total === 1 ? 'y ejecutar' : `las ${total} y ejecutar`}`
        : `Ejecutar ${approved} de ${total}`,
    resuming: 'Ejecutando lo aprobado…',
    pending: 'Esperando tu aprobación…',
  },
  outcome: {
    executed: 'Hecho',
    failed: 'Falló',
    rejected: 'Rechazada',
    blocked: 'No se ejecutó',
  } as Record<string, string>,
  progress: {
    start: 'Pensando…',
  },
} as const;

export const QA_DOMAIN_LABELS: Record<string, string> = {
  azure: 'Azure DevOps',
  plan: 'Planes de la app',
  codigo: 'Código',
};
