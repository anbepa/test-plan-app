import { Injectable, inject } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { SupabaseClientService } from '../database/supabase-client.service';

/** Prompt frecuente del agente de la HU: botón en el chat que llena la pregunta. */
export interface HuAgentPrompt {
  id: string;
  /** Texto del botón. */
  label: string;
  /** Pregunta que se escribe en la caja de texto. */
  text: string;
  /** Enciende "Pensar a fondo" al usarlo. */
  deep: boolean;
}

export const HU_AGENT_PROMPT_LIMITS = { maxPrompts: 12, maxLabel: 40, maxText: 4000 };

const NO_CHANGES =
  'Usa nombres reales del código y marca "(no verificado)" lo que no confirmes (triggers, jobs, contenido de vistas, otros sistemas). No propongas cambios a la matriz.';

/** Los 4 prompts con los que arranca cada usuario (y los que restaura "Restaurar predeterminados"). */
export const DEFAULT_HU_AGENT_PROMPTS: HuAgentPrompt[] = [
  {
    id: 'default-e2e',
    label: 'Flujo E2E y datos desde cero',
    deep: true,
    text: [
      'Necesito entender esta HU de punta a punta (E2E) para preparar la data desde cero y probarla. Respóndeme con diagramas, sin tablas.',
      'Revisa el código (los PR de la HU y, si algo queda fuera, el índice del aplicativo) y arma:',
      '1. Mapa E2E (flowchart TD): desde la pantalla o el archivo de entrada, un subgraph por servicio, hasta el estado final. Tablas y vistas como cilindros, con flechas "lee" y "INSERT/UPDATE/DELETE" hacia ellas.',
      '2. Camino de los datos (sequenceDiagram con autonumber): Pantalla → servicios → BD, con cada SELECT, INSERT, UPDATE o DELETE (tabla y campos clave), el estado que deja (Note) y los caminos de error con alt.',
      '3. Receta de datos desde cero (flowchart TD numerado 1 → 2 → 3…, de arriba hacia abajo): en qué orden debe existir la data previa (catálogos, cliente, radicado, facturas, configuraciones…), en qué tabla y qué campo = valor exige el código para pasar cada validación. Debajo, un solo bloque sql con el query para encontrar o verificar cada paso en QA (comentario -- 1., -- 2.…).',
      '4. Dónde queda cada resultado (flowchart LR): de la entrada a cada camino (éxito en verde, cada error en rojo) y la tabla, campos y estado donde queda. Debajo, un bloque sql con el query para verificar cada camino.',
      NO_CHANGES,
    ].join('\n'),
  },
  {
    id: 'default-validations',
    label: 'Diagrama de validaciones',
    deep: true,
    text: [
      'Revisa el código de esta HU y dame un diagrama de flujo (flowchart TD), sin tablas, con cada validación que se hace al dato (por fila, factura o registro) en orden.',
      'Cada validación es un rombo con la condición real y el campo que revisa; si pasa sigue a la siguiente; si falla va a un nodo rojo con la tabla, el estado y el mensaje exacto.',
      'En la flecha de cada camino pon el escenario de la matriz que lo cubre (CP…); si ningún escenario lo cubre, márcalo en amarillo "sin escenario".',
      'Debajo, en 2-3 líneas: qué caminos quedan sin escenario.',
      NO_CHANGES,
    ].join('\n'),
  },
  {
    id: 'default-explain',
    label: 'Explicar + queries',
    deep: true,
    text: [
      'Explícame esta HU breve y directo, como a un funcional que no conoce el sistema: qué hace por cada criterio de aceptación.',
      'Por cada ítem dame el query SQL literal del código que lo implementa (en bloque sql) con su fuente archivo:línea. Si un ítem no tiene query, dilo.',
    ].join('\n'),
  },
  {
    id: 'default-clean-data',
    label: 'Quitar data de prueba',
    deep: false,
    text:
      'Sin cambiar la lógica de los escenarios, quita la data de prueba (radicados, NIT, nombres, números de factura, fechas, ' +
      'plantillas, celdas y filas) de las precondiciones y de los pasos de todos los escenarios, para dejarlos más directos. ' +
      'No toques títulos ni resultados esperados. Déjalo como propuesta.',
  },
];

/** Limpia una lista que viene de la BD o del formulario: recorta, descarta vacíos y repite ids. */
export function normalizeHuAgentPrompts(value: unknown): HuAgentPrompt[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: HuAgentPrompt[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<HuAgentPrompt>;
    const label = String(item.label ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, HU_AGENT_PROMPT_LIMITS.maxLabel);
    const text = String(item.text ?? '')
      .trim()
      .slice(0, HU_AGENT_PROMPT_LIMITS.maxText);
    if (!label || !text) continue;
    let id = String(item.id ?? '').trim() || newPromptId();
    while (seen.has(id)) id = newPromptId();
    seen.add(id);
    out.push({ id, label, text, deep: !!item.deep });
    if (out.length >= HU_AGENT_PROMPT_LIMITS.maxPrompts) break;
  }
  return out;
}

export function newPromptId(): string {
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Prompts del agente de la HU por usuario (tabla hu_agent_prompts). Sin fila guardada, los predeterminados.
 * El chat se suscribe a prompts$, así que un cambio en Configuración se ve sin recargar.
 */
@Injectable({ providedIn: 'root' })
export class HuAgentPromptsService {
  private supabaseClient = inject(SupabaseClientService);

  private readonly subject = new BehaviorSubject<HuAgentPrompt[]>(DEFAULT_HU_AGENT_PROMPTS);
  readonly prompts$ = this.subject.asObservable();
  private inFlight: Promise<HuAgentPrompt[]> | null = null;
  private loadedFor = '';

  private get db() {
    return this.supabaseClient.supabase;
  }

  /** Carga y publica la lista del usuario de la sesión (una vez por usuario). Si falla, quedan los actuales. */
  async load(force = false): Promise<HuAgentPrompt[]> {
    const userId = await this.sessionUserId();
    if (!userId) return this.publish(DEFAULT_HU_AGENT_PROMPTS);
    if (!force && this.loadedFor === userId) return this.subject.value;
    if (!force && this.inFlight) return this.inFlight;
    this.inFlight = (async () => {
      const { data, error } = await this.db
        .from('hu_agent_prompts')
        .select('prompts')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) {
        console.warn('No se pudieron cargar los prompts del agente:', error.message);
        return this.subject.value;
      }
      this.loadedFor = userId;
      return this.publish(data ? normalizeHuAgentPrompts(data.prompts) : DEFAULT_HU_AGENT_PROMPTS);
    })().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  async save(prompts: HuAgentPrompt[]): Promise<HuAgentPrompt[]> {
    const clean = normalizeHuAgentPrompts(prompts);
    const userId = await this.userId();
    const { error } = await this.db
      .from('hu_agent_prompts')
      .upsert({ user_id: userId, prompts: clean }, { onConflict: 'user_id' });
    if (error) throw new Error(error.message);
    this.loadedFor = userId;
    return this.publish(clean);
  }

  /** Vuelve a los predeterminados (borra la fila del usuario). */
  async reset(): Promise<HuAgentPrompt[]> {
    const userId = await this.userId();
    const { error } = await this.db.from('hu_agent_prompts').delete().eq('user_id', userId);
    if (error) throw new Error(error.message);
    this.loadedFor = userId;
    return this.publish(DEFAULT_HU_AGENT_PROMPTS);
  }

  private publish(prompts: HuAgentPrompt[]): HuAgentPrompt[] {
    const copy = prompts.map((p) => ({ ...p }));
    this.subject.next(copy);
    return copy;
  }

  /** Usuario de la sesión local (sin ir a la red); '' si no hay sesión. */
  private async sessionUserId(): Promise<string> {
    const { data } = await this.db.auth.getSession();
    return data?.session?.user?.id || '';
  }

  private async userId(): Promise<string> {
    const { data } = await this.db.auth.getUser();
    const id = data?.user?.id;
    if (!id) throw new Error('Sesión inválida. Inicia sesión nuevamente.');
    return id;
  }
}
