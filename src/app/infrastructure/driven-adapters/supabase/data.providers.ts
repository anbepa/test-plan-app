import { EnvironmentProviders, makeEnvironmentProviders } from '@angular/core';
import { TestPlanGateway } from '@domain/models/test-plan/gateway/test-plan.gateway';
import { UserStoryGateway } from '@domain/models/user-story/gateway/user-story.gateway';
import { TestRunGateway } from '@domain/models/test-run/gateway/test-run.gateway';
import { QaAgentConversationGateway } from '@domain/models/qa-agent-conversation/gateway/qa-agent-conversation.gateway';
import { HuAgentMemoryGateway } from '@domain/models/hu-agent-memory/gateway/hu-agent-memory.gateway';
import { HuAgentPromptsGateway } from '@domain/models/hu-agent-prompts/gateway/hu-agent-prompts.gateway';
import { UserSettingsGateway } from '@domain/models/user-settings/gateway/user-settings.gateway';
import { SerenityResultsGateway } from '@domain/models/serenity-results/gateway/serenity-results.gateway';
import { EvidenceStorageGateway } from '@domain/models/evidence-storage/gateway/evidence-storage.gateway';
import { ExecutionRecordsGateway } from '@domain/models/execution-records/gateway/execution-records.gateway';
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
    { provide: TestPlanGateway, useExisting: SupabaseTestPlanAdapter },
    { provide: UserStoryGateway, useExisting: SupabaseUserStoryAdapter },
    { provide: TestRunGateway, useExisting: SupabaseTestRunAdapter },
    { provide: QaAgentConversationGateway, useExisting: SupabaseQaAgentConversationAdapter },
    { provide: HuAgentMemoryGateway, useExisting: SupabaseHuAgentMemoryAdapter },
    { provide: HuAgentPromptsGateway, useExisting: SupabaseHuAgentPromptsAdapter },
    { provide: UserSettingsGateway, useExisting: SupabaseUserSettingsAdapter },
    { provide: SerenityResultsGateway, useExisting: SupabaseSerenityResultsAdapter },
    { provide: EvidenceStorageGateway, useExisting: SupabaseEvidenceStorageAdapter },
    { provide: ExecutionRecordsGateway, useExisting: SupabaseExecutionRecordsAdapter },
  ]);
}
