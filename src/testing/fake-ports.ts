import { Provider } from '@angular/core';
import { AuthGateway } from '@core/auth/auth-gateway.port';
import { EvidenceStoragePort } from '@core/data/ports/evidence-storage.port';
import { ExecutionRecordsPort } from '@core/data/ports/execution-records.port';
import { HuAgentMemoryPort } from '@core/data/ports/hu-agent-memory.port';
import { HuAgentPromptsPort } from '@core/data/ports/hu-agent-prompts.port';
import { QaAgentConversationPort } from '@core/data/ports/qa-agent-conversation.port';
import { SerenityResultsPort } from '@core/data/ports/serenity-results.port';
import { TestPlanPort } from '@core/data/ports/test-plan.port';
import { TestRunPort } from '@core/data/ports/test-run.port';
import { UserSettingsPort } from '@core/data/ports/user-settings.port';
import { UserStoryPort } from '@core/data/ports/user-story.port';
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
  testPlans: Spied<TestPlanPort>;
  userStories: Spied<UserStoryPort>;
  testRuns: Spied<TestRunPort>;
  settings: Spied<UserSettingsPort>;
  evidence: Spied<EvidenceStoragePort>;
  executions: Spied<ExecutionRecordsPort>;
  serenity: Spied<SerenityResultsPort>;
  conversations: Spied<QaAgentConversationPort>;
  huMemory: Spied<HuAgentMemoryPort>;
  huPrompts: Spied<HuAgentPromptsPort>;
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
    testPlans: fakePort<TestPlanPort>('TestPlanPort', {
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
    userStories: fakePort<UserStoryPort>('UserStoryPort', {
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
    testRuns: fakePort<TestRunPort>('TestRunPort', {
      listByUser: [],
      create: undefined,
      delete: undefined,
      findExecutionId: null,
      linkExecution: undefined,
      updateProgress: undefined,
    }),
    settings: fakePort<UserSettingsPort>('UserSettingsPort', {
      getRiskMatrix: null,
      saveRiskMatrix: undefined,
      getGeneralSections: null,
      saveGeneralSections: undefined,
      getCells: null,
      saveCells: undefined,
      removeCells: undefined,
    }),
    evidence: fakePort<EvidenceStoragePort>('EvidenceStoragePort', {
      upload: ok,
      remove: ok,
      download: ok,
      list: { data: [], error: null },
    }),
    executions: fakePort<ExecutionRecordsPort>('ExecutionRecordsPort', {
      listByUser: { data: [], error: null },
      listSummaries: { data: [], error: null },
      get: ok,
      upsert: ok,
      delete: ok,
      deleteAll: ok,
    }),
    serenity: fakePort<SerenityResultsPort>('SerenityResultsPort', {
      latest: [],
      findById: null,
      upsert: undefined,
      remove: undefined,
      uploadBundle: undefined,
      listBundles: [],
      removeBundles: undefined,
    }),
    conversations: fakePort<QaAgentConversationPort>('QaAgentConversationPort', {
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
    huMemory: fakePort<HuAgentMemoryPort>('HuAgentMemoryPort', { findByKeys: [], upsert: undefined }),
    huPrompts: fakePort<HuAgentPromptsPort>('HuAgentPromptsPort', {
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
    { provide: TestPlanPort, useValue: ports.testPlans },
    { provide: UserStoryPort, useValue: ports.userStories },
    { provide: TestRunPort, useValue: ports.testRuns },
    { provide: UserSettingsPort, useValue: ports.settings },
    { provide: EvidenceStoragePort, useValue: ports.evidence },
    { provide: ExecutionRecordsPort, useValue: ports.executions },
    { provide: SerenityResultsPort, useValue: ports.serenity },
    { provide: QaAgentConversationPort, useValue: ports.conversations },
    { provide: HuAgentMemoryPort, useValue: ports.huMemory },
    { provide: HuAgentPromptsPort, useValue: ports.huPrompts },
  ];
}
