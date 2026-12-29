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
  confirmDeleteTitle: (title: string) => `¿Eliminar «${title}»?`,
  confirmDeleteHint: 'No se puede deshacer.',
  deleteAction: 'Eliminar',
  cancelAction: 'Cancelar',
  showConversations: 'Conversaciones',
  hideConversations: 'Ocultar conversaciones',
  loadingList: 'Cargando conversaciones…',
  loadingConversation: 'Cargando la conversación…',
  placeholder: 'Escribe tu pedido… (Enter envía, Shift+Enter salto de línea, Esc detiene)',
  /** En el celular Enter hace salto de línea y se envía con el botón. */
  placeholderTouch: 'Escribe tu pedido…',
  inputLabel: 'Pedido para el Agente de QA',
  emptyTitle: '¿En qué te ayudo?',
  emptyHint: 'Elige una de tus preguntas frecuentes, aquí abajo, o escribe tu pedido.',
  files: {
    attach: 'Adjuntar evidencias o un log (también puedes pegar una captura)',
    label: 'Archivos adjuntos',
    remove: 'Quitar',
    tooBig: (names: string[]) =>
      `${names.map((name) => `«${name}»`).join(', ')} ${names.length > 1 ? 'superan' : 'supera'} los 10 MB.`,
    tooMany: (max: number, left: number) =>
      `Se pueden adjuntar ${max} archivos a la vez: ${left > 1 ? `${left} quedaron` : 'uno quedó'} por fuera.`,
    unread: (names: string[]) =>
      `No se pudo leer ${names.map((name) => `«${name}»`).join(', ')}. Si lo tienes abierto o lo acabas de cambiar, guárdalo, ciérralo y adjúntalo de nuevo.`,
    /** Nombre de una captura pegada: el portapapeles siempre la llama «image.png». */
    pasted: (n: number) => `captura_${n}.png`,
    note: 'Pídele guardarlos como evidencia: «guárdalos en el CP2, paso 3». Se guardan solo si apruebas. El agente lee el texto y las tablas; las imágenes no las ve.',
  },
  handoffHint: 'El agente preparó esta pantalla:',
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
  pipelines: 'Pipelines',
  ejecucion: 'Ejecución',
  codigo: 'Código',
};
