import type { ContextSource } from './code-agent.model';
// src/app/models/hu-data.model.ts

// Definiciones para Casos de Prueba Detallados
export interface TestCaseStep {
  numero_paso: number;
  accion: string;
  dbId?: string;
}

export interface DetailedTestCase {
  title: string;
  preconditions: string;
  steps: TestCaseStep[];
  expectedResults: string;
  /** Criterios de aceptación atómicos cubiertos por el caso (ej. ["CA-01", "CA-04"]) */
  coveredCriteria?: string[];
  /** Técnica de diseño realmente aplicada al caso */
  technique?: string;
  isExpanded?: boolean;
  dbId?: string;
  position?: number;
}

// --- Tipo para el Modo de Generación ---
export type GenerationMode = 'text';

// --- Interfaces para Ejecución del Plan ---
export interface AssetEvidence {
  id: string;
  stepId: string;
  fileName: string;
  type: 'image' | 'csv';
  /** Título o descripción breve de la evidencia (visible en galería y reporte DOCX) */
  description?: string;
  // Para imágenes
  base64Data?: string;
  originalBase64?: string;
  editorStateJson?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  // Para CSV/Datos
  tabularData?: unknown[][];
  rowColors?: string[];
  csvConfig?: {
    hasHeader: boolean;
    delimiter: string;
  };
  timestamp: number;
}

export interface ExecutionStep {
  stepId: string;
  dbId?: string;
  numero_paso: number;
  accion: string;
  status: 'pending' | 'in-progress' | 'completed' | 'failed';
  notes?: string;
  evidenceColumns?: number;
  evidenceRows?: number;
  evidences: AssetEvidence[];
}

export interface TestCaseExecution {
  testCaseId: string;
  dbId?: string;
  title: string;
  preconditions: string;
  steps: ExecutionStep[];
  expectedResults: string;
  startedAt?: number;
  completedAt?: number;
  notes?: string;
  status: 'pending' | 'in-progress' | 'completed' | 'failed';
}

export interface PlanExecution {
  id: string;
  huId: string;
  huDbUuid?: string; // UUID de la tabla user_stories
  huTitle: string;
  testCases: TestCaseExecution[];
  deletedTestCaseDbIds?: string[]; // Para rastrear eliminaciones intencionales por ID
  deletedTestCaseTitles?: string[]; // Fallback para rastrear eliminaciones por título si no hay ID
  huFingerprint?: string; // Para rastrear el estado del blueprint original y evitar reconciliaciones destructivas
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
}

// --- Interfaces para Test Runs ---
export type TestRunStatus = 'Pending' | 'In Progress' | 'Completed' | 'Failed' | 'Blocked';

export interface TestRun {
  id: string;
  name: string;
  huId: string;
  huTitle: string;
  testPlanId: string;
  testPlanTitle: string;
  status: TestRunStatus;
  notes: string;
  tags: string[];
  milestone: string;
  /** IDs of selected test cases (empty = all) */
  selectedTestCaseIds: string[];
  includeAllTestCases: boolean;
  totalTestCases: number;
  completedTestCases: number;
  /** Links to PlanExecution.id when execution starts */
  executionId?: string;
  createdAt: number;
  updatedAt: number;
}

// --- Interfaz Principal HUData ---
export interface HUData {
  id: string;
  dbUuid?: string;
  title: string;
  sprint: string;
  originalInput: {
    generationMode: GenerationMode;
    description: string;
    acceptanceCriteria: string;
    selectedTechnique?: string;
    userRequest?: string;
    /** Contexto técnico del agente de código (Azure Repos). Opcional. */
    codeContext?: string;
    contextSource?: ContextSource;
  };
  generatedScope?: string;
  generatedTestCaseTitles?: string;
  testCasesCount?: number;
  detailedTestCases?: DetailedTestCase[];
  editingScope?: boolean;
  editingTestCases?: boolean;
  editingScenariosTestCases?: boolean;
  isScopeDetailsOpen?: boolean;
  isScenariosDetailsOpen?: boolean;
  isExpanded?: boolean;
  loadingScope?: boolean;
  errorScope?: string | null;
  refinementTechnique?: string;
  refinementContext?: string;
}
