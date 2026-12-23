import type { QaWorkItemDetail } from '@core/ai/qa-agent/qa-agent.models';

/** Lectura de una historia de usuario en Azure DevOps. */
export abstract class WorkItemGateway {
  abstract getWorkItem(id: number): Promise<QaWorkItemDetail>;
}
