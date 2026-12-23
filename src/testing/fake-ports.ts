import { Provider } from '@angular/core';
import { AuthGateway } from '@domain/models/auth/gateway/auth.gateway';
import { EvidenceStorageGateway } from '@domain/models/evidence-storage/gateway/evidence-storage.gateway';
import { ExecutionRecordsGateway } from '@domain/models/execution-records/gateway/execution-records.gateway';
import { HuAgentMemoryGateway } from '@domain/models/hu-agent-memory/gateway/hu-agent-memory.gateway';
import { HuAgentPromptsGateway } from '@domain/models/hu-agent-prompts/gateway/hu-agent-prompts.gateway';
import { QaAgentConversationGateway } from '@domain/models/qa-agent-conversation/gateway/qa-agent-conversation.gateway';
import { SerenityResultsGateway } from '@domain/models/serenity-results/gateway/serenity-results.gateway';
import { TestPlanGateway } from '@domain/models/test-plan/gateway/test-plan.gateway';
import { TestRunGateway } from '@domain/models/test-run/gateway/test-run.gateway';
import { UserSettingsGateway } from '@domain/models/user-settings/gateway/user-settings.gateway';
import { UserStoryGateway } from '@domain/models/user-story/gateway/user-story.gateway';
import { FAKE_SESSION } from './fixtures/session.fixture';

type Spied<T> = jasmine.SpyObj<T>;

/**
 * Crea un spy por método. Si el valor por defecto es una función se usa como
 * implementación; si no, el spy resuelve una promesa con ese valor.
 */
function fakePort<T>(name: string, defaults: Record<string, unknown>): Spied<T> {
  const spy = jasmine.createSpyObj<T>(name, Object.keys(defaults) as unknown as jasmine.SpyObjMethodNames<T>);
  for (const [method, value] of Object.entries(defaults)) {
    const fn = (spy as unknown as Record<string, jasmine.Spy>)[method];
    if (typeof value === 'function') fn.and.callFake(value as (...args: unknown[]) => unknown);
    else fn.and.resolveTo(value);
  }
  return spy;
}

const ok = { data: null, error: null };

export interface FakePorts {
  auth: Spied<AuthGateway>;
  testPlans: Spied<TestPlanGateway>;
  userStories: Spied<UserStoryGateway>;
  testRuns: Spied<TestRunGateway>;
  settings: Spied<UserSettingsGateway>;
  evidence: Spied<EvidenceStorageGateway>;
  executions: Spied<ExecutionRecordsGateway>;
  serenity: Spied<SerenityResultsGateway>;
  conversations: Spied<QaAgentConversationGateway>;
  huMemory: Spied<HuAgentMemoryGateway>;
  huPrompts: Spied<HuAgentPromptsGateway>;
}

/** Puertos de datos y de identidad simulados: ninguna prueba llega a Supabase. */
export function createFakePorts(): FakePorts {
  return {
    auth: fakePort<AuthGateway>('AuthGateway', {
      getSession: { data: FAKE_SESSION, error: null },
      refreshSession: { data: FAKE_SESSION, error: null },
      getUser: { data: FAKE_SESSION.user, error: null },
      signInWithPassword: { error: null },
      signUp: { data: { session: FAKE_SESSION }, error: null },
      signOut: { error: null },
      onAuthStateChange: () => undefined,
      emailByUsername: { data: null, error: null },
      isUsernameAvailable: { data: true, error: null },
    }),
    testPlans: fakePort<TestPlanGateway>('TestPlanGateway', {
      isReady: () => true,
      recentByUser: [],
      getCellName: null,
      setCellName: undefined,
      saveComplete: 'plan-1',
      listWithRelations: { data: [], count: 0 },
      searchForPicker: { data: [], count: 0, matchedHuIds: [] },
      listSummaries: { data: [], count: 0 },
      listHeaders: [],
      getHeaderById: null,
      getById: null,
      update: undefined,
      delete: undefined,
      getRiskStrategy: null,
      upsertRiskStrategy: undefined,
      statistics: { testPlans: 0, userStories: 0, testCases: 0 },
    }),
    userStories: fakePort<UserStoryGateway>('UserStoryGateway', {
      findWithTestCases: null,
      create: 'hu-db-1',
      updateMetadata: undefined,
      saveScenariosSafe: { success: true },
      createIndividual: 'hu-db-1',
      assignToTestPlan: undefined,
      listOrphans: [],
      customIds: {},
      getWithTestCases: null,
      updateRefinement: undefined,
      syncPlanUserStories: undefined,
      replacePlanUserStories: undefined,
      syncTestCases: undefined,
      deleteTestCases: undefined,
      saveTestCase: 'tc-db-1',
    }),
    testRuns: fakePort<TestRunGateway>('TestRunGateway', {
      listByUser: [],
      create: undefined,
      delete: undefined,
      findExecutionId: null,
      linkExecution: undefined,
      updateProgress: undefined,
    }),
    settings: fakePort<UserSettingsGateway>('UserSettingsGateway', {
      getRiskMatrix: null,
      saveRiskMatrix: undefined,
      getGeneralSections: null,
      saveGeneralSections: undefined,
      getCells: null,
      saveCells: undefined,
      removeCells: undefined,
    }),
    evidence: fakePort<EvidenceStorageGateway>('EvidenceStorageGateway', {
      upload: ok,
      remove: ok,
      download: ok,
      list: { data: [], error: null },
    }),
    executions: fakePort<ExecutionRecordsGateway>('ExecutionRecordsGateway', {
      listByUser: { data: [], error: null },
      listSummaries: { data: [], error: null },
      get: ok,
      upsert: ok,
      delete: ok,
      deleteAll: ok,
    }),
    serenity: fakePort<SerenityResultsGateway>('SerenityResultsGateway', {
      latest: [],
      findById: null,
      upsert: undefined,
      remove: undefined,
      uploadBundle: undefined,
      listBundles: [],
      removeBundles: undefined,
    }),
    conversations: fakePort<QaAgentConversationGateway>('QaAgentConversationGateway', {
      list: [],
      get: null,
      create: { id: 'conv-1', title: '', messages: [], context: { facts: [], domains: [] } },
      save: undefined,
      remove: undefined,
      recordPending: undefined,
      recordDecisions: undefined,
      recordOutcome: undefined,
      expirePending: undefined,
    }),
    huMemory: fakePort<HuAgentMemoryGateway>('HuAgentMemoryGateway', { findByKeys: [], upsert: undefined }),
    huPrompts: fakePort<HuAgentPromptsGateway>('HuAgentPromptsGateway', {
      get: null,
      save: undefined,
      remove: undefined,
    }),
  };
}

/** Providers que reemplazan `provideSupabaseData()` y `provideSupabaseAuth()` en TestBed. */
export function provideFakePorts(ports: FakePorts = createFakePorts()): Provider[] {
  return [
    { provide: AuthGateway, useValue: ports.auth },
    { provide: TestPlanGateway, useValue: ports.testPlans },
    { provide: UserStoryGateway, useValue: ports.userStories },
    { provide: TestRunGateway, useValue: ports.testRuns },
    { provide: UserSettingsGateway, useValue: ports.settings },
    { provide: EvidenceStorageGateway, useValue: ports.evidence },
    { provide: ExecutionRecordsGateway, useValue: ports.executions },
    { provide: SerenityResultsGateway, useValue: ports.serenity },
    { provide: QaAgentConversationGateway, useValue: ports.conversations },
    { provide: HuAgentMemoryGateway, useValue: ports.huMemory },
    { provide: HuAgentPromptsGateway, useValue: ports.huPrompts },
  ];
}
