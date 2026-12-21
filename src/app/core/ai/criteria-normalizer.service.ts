import { Injectable, inject } from '@angular/core';
import { CodeExplorerAgentService } from './code-explorer-agent.service';
import { AGENT_CRITERIA_SYSTEM, AGENT_CRITERIA_USER } from '../config/criteria-prompt';
import { CriterionDoubt as AgentCriterionDoubt, doubtsOfCriteria } from './criteria-doubts';
import { formatNormalizedCriteria, isNormalizedCriteria, parseNormalizedCriteria } from './criteria-normalizer';

/**
 * Convierte los criterios del funcional en una lista numerada de criterios
 * verificables (CA-xx). Mismo texto → misma lista: se memoriza por sesión.
 */
@Injectable({
  providedIn: 'root',
})
export class CriteriaNormalizerService {
  private llm = inject(CodeExplorerAgentService);

  private readonly cache = new Map<string, Promise<string>>();
  private readonly doubtsByKey = new Map<string, AgentCriterionDoubt[]>();

  /** Dudas para el área funcional de la última interpretación de estos criterios . */
  doubts(description: string, acceptanceCriteria: string): AgentCriterionDoubt[] {
    return this.doubtsByKey.get(`${description}\u0000${(acceptanceCriteria || '').trim()}`) || [];
  }

  /** Lista normalizada, o '' si no se pudo interpretar (se usan los criterios originales). */
  normalize(description: string, acceptanceCriteria: string): Promise<string> {
    const criteria = (acceptanceCriteria || '').trim();
    if (!criteria) return Promise.resolve('');
    if (isNormalizedCriteria(criteria)) return Promise.resolve(criteria);

    const key = `${description}\u0000${criteria}`;
    if (!this.cache.has(key)) {
      const request = this.llm
        .complete([
          { role: 'system', content: AGENT_CRITERIA_SYSTEM },
          { role: 'user', content: AGENT_CRITERIA_USER(description, criteria) },
        ])
        .then((raw) => {
          const groups = parseNormalizedCriteria(raw);
          this.doubtsByKey.set(key, doubtsOfCriteria(groups));
          return formatNormalizedCriteria(groups);
        });
      request.catch(() => this.cache.delete(key));
      this.cache.set(key, request);
    }
    return this.cache.get(key)!;
  }
}
