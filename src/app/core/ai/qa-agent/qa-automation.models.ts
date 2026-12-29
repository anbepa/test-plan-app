/** Tipos del Agente de QA: automatizaciones y su corrida en el ambiente de estabilización. */

// ─── Automatización (Etapa 8) ───────────────────────────────────────────────

export interface QaAutomationFile {
  path: string;
  content: string;
}

export interface QaAutomationIndex {
  repo: string;
  ref: string;
  root: string;
  files: string[];
  steps: { keyword: string; expression: string; file: string; method?: string }[];
  classes: { fqn: string; name: string; kind: string; file: string }[];
  features: { file: string; name: string; tags: string[]; scenarios: { name: string; tags: string[] }[] }[];
  runners: { file: string; resource: string }[];
}

export interface QaAutomationValidation {
  base: string;
  ok: boolean;
  errors: string[];
  warnings: string[];
  summary: { files: number; features: number; scenarios: number; steps: number; newStepDefinitions: number };
}

export interface QaAutomationBuild {
  id: number;
  number?: string;
  status?: string;
  result?: string;
  branch?: string;
  commit?: string;
  finished?: string;
  url?: string;
}

export interface QaStabilizationRun {
  releaseId: number;
  releaseName?: string;
  build: { id: number; number?: string; commit?: string };
  previousBuildId?: string;
  onlyTag?: string;
  definitionRestored: boolean;
  url?: string;
}

export interface QaStabilizationTests {
  status?: string;
  task?: string;
  taskStatus?: string;
  failed: string[];
  total?: number;
  failedCount?: number;
}

export interface QaStabilizationResult {
  releaseId: number;
  releaseName?: string;
  description?: string;
  url?: string;
  status?: string;
  finished: boolean;
  current: QaStabilizationTests;
  previous?: QaStabilizationTests & { releaseId: number; releaseName?: string };
  comparison?: { newFailures: string[]; alreadyFailing: string[]; fixed: string[] };
  /** Últimas corridas del ambiente, de la más nueva a la más antigua. */
  recent?: { releaseId: number; releaseName?: string; status?: string; createdOn?: string; description?: string }[];
}

/** Repositorio de automatización (Serenity BDD + Screenplay) y su pipeline de estabilización. */
export interface QaAutomationDesk {
  automationIndex(ref?: string): Promise<QaAutomationIndex>;
  automationTree(
    dir?: string,
    ref?: string,
    recursive?: boolean,
  ): Promise<{ ref: string; path: string; files: string[]; dirs: string[] }>;
  automationFile(file: string, ref?: string): Promise<{ path: string; ref: string; lines: number; content: string }>;
  validateAutomation(files: QaAutomationFile[], huId?: number): Promise<QaAutomationValidation>;
  /** Por rama o, si solo se conoce la HU, por la rama feature/<HU>_… que tenga en GitHub. */
  automationBuilds(target: {
    branch?: string;
    huId?: number;
  }): Promise<{ branch: string; otherBranches?: string[]; builds: QaAutomationBuild[] }>;
  /** Sin id: la corrida más reciente del ambiente de estabilización. */
  stabilizationResult(releaseId?: number): Promise<QaStabilizationResult>;
  createAutomationBranch(
    huId: number,
    functionName: string,
  ): Promise<{ branch: string; created: boolean; base: string; url?: string }>;
  commitAutomation(input: { branch: string; message: string; files: QaAutomationFile[]; huId?: number }): Promise<{
    branch: string;
    commit: string;
    files: string[];
    url?: string;
    warnings?: string[];
  }>;
  automationPullRequest(input: {
    branch: string;
    title: string;
    description?: string;
  }): Promise<{ number: number; url?: string; draft: boolean; base: string }>;
  runStabilization(branch: string, buildId?: number, onlyTag?: string): Promise<QaStabilizationRun>;
}
