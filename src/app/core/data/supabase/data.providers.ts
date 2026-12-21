import { EnvironmentProviders, makeEnvironmentProviders } from '@angular/core';
import { TestPlanPort } from '../ports/test-plan.port';
import { UserStoryPort } from '../ports/user-story.port';
import { TestRunPort } from '../ports/test-run.port';
import { QaAgentConversationPort } from '../ports/qa-agent-conversation.port';
import { HuAgentMemoryPort } from '../ports/hu-agent-memory.port';
import { HuAgentPromptsPort } from '../ports/hu-agent-prompts.port';
import { UserSettingsPort } from '../ports/user-settings.port';
import { SerenityResultsPort } from '../ports/serenity-results.port';
import { EvidenceStoragePort } from '../ports/evidence-storage.port';
import { ExecutionRecordsPort } from '../ports/execution-records.port';
import { SupabaseTestPlanAdapter } from './supabase-test-plan.adapter';
import { SupabaseUserStoryAdapter } from './supabase-user-story.adapter';
import { SupabaseTestRunAdapter } from './supabase-test-run.adapter';
import { SupabaseQaAgentConversationAdapter } from './supabase-qa-agent-conversation.adapter';
import {
  SupabaseHuAgentMemoryAdapter,
  SupabaseHuAgentPromptsAdapter,
  SupabaseUserSettingsAdapter,
} from './supabase-user-data.adapters';
import { SupabaseSerenityResultsAdapter } from './supabase-serenity-results.adapter';
import { SupabaseEvidenceStorageAdapter, SupabaseExecutionRecordsAdapter } from './supabase-execution.adapters';

/**
 * Implementación de cada puerto de datos. En la migración al BFF se cambia
 * cada `useExisting` por su adaptador HTTP (`core/data/http`).
 */
export function provideSupabaseData(): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: TestPlanPort, useExisting: SupabaseTestPlanAdapter },
    { provide: UserStoryPort, useExisting: SupabaseUserStoryAdapter },
    { provide: TestRunPort, useExisting: SupabaseTestRunAdapter },
    { provide: QaAgentConversationPort, useExisting: SupabaseQaAgentConversationAdapter },
    { provide: HuAgentMemoryPort, useExisting: SupabaseHuAgentMemoryAdapter },
    { provide: HuAgentPromptsPort, useExisting: SupabaseHuAgentPromptsAdapter },
    { provide: UserSettingsPort, useExisting: SupabaseUserSettingsAdapter },
    { provide: SerenityResultsPort, useExisting: SupabaseSerenityResultsAdapter },
    { provide: EvidenceStoragePort, useExisting: SupabaseEvidenceStorageAdapter },
    { provide: ExecutionRecordsPort, useExisting: SupabaseExecutionRecordsAdapter },
  ]);
}
