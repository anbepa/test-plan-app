import { Provider } from '@angular/core';
import { QaAgentService } from '@core/ai/qa-agent/qa-agent.service';
import { RiskMatrixGateway } from '@domain/models/risk-matrix/gateway/risk-matrix.gateway';
import { ScenarioExportGateway } from '@domain/models/scenario-export/gateway/scenario-export.gateway';
import { SerenityReportGateway } from '@domain/models/serenity-report/gateway/serenity-report.gateway';
import { WorkItemGateway } from '@domain/models/work-item/gateway/work-item.gateway';
import { QaExecutionDeskService } from '@domain/usecases/execution/qa-execution-desk.service';
import { QaPlanDeskService } from '@domain/usecases/plan/qa-plan-desk.service';
import { QaScenarioWorkbenchService } from '@domain/usecases/plan/qa-scenario-workbench.service';
import { RiskMatrixUploadService } from '@domain/usecases/plan/risk-matrix-upload.service';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { AzureTestPlansService } from '@infrastructure/driven-adapters/integrations/azure-test-plans.service';
import { ExportService } from '@infrastructure/helpers/export/export.service';
import { SerenityReportService } from '@infrastructure/helpers/export/serenity-report.service';

/**
 * Servicios y contratos del Agente de QA. Se registran en su ruta y no en `app.config.ts`:
 * así viajan con la pantalla y no aumentan la carga inicial de la app.
 */
export const QA_AGENT_PROVIDERS: Provider[] = [
  QaAgentService,
  QaPlanDeskService,
  QaScenarioWorkbenchService,
  QaExecutionDeskService,
  RiskMatrixUploadService,
  AzureTestPlansService,
  { provide: ScenarioExportGateway, useExisting: ExportService },
  { provide: WorkItemGateway, useExisting: AzureTestPlansService },
  { provide: RiskMatrixGateway, useExisting: AzureDevOpsEvidenceService },
  { provide: SerenityReportGateway, useExisting: SerenityReportService },
];
