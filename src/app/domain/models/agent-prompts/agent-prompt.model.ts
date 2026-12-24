/** Agentes con prompts propios: el de la HU y el de QA. */
export type PromptAgent = 'hu' | 'qa';

/** Prompt frecuente de un agente: botón en el chat que llena la pregunta. */
export interface AgentPrompt {
  id: string;
  /** Texto del botón. */
  label: string;
  /** Pregunta que se escribe en la caja de texto. Lo que cambia cada vez va entre corchetes: `[número de HU]`. */
  text: string;
}

const BLANK = /\[[^[\]\n]{2,40}\]/g;

/**
 * Primer espacio de un prompt que sigue sin llenar en la pregunta; '' si no queda ninguno.
 * Solo cuentan los que vienen de los prompts: un `[texto]` escrito a mano no estorba.
 */
export function pendingBlank(question: string, prompts: readonly AgentPrompt[]): string {
  return (question.match(BLANK) ?? []).find((blank) => prompts.some((prompt) => prompt.text.includes(blank))) ?? '';
}
