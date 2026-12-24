import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { HuAgentPromptsService } from '@core/ai/hu-agent-prompts.service';
import { QaAgentPromptsService } from '@core/ai/qa-agent/qa-agent-prompts.service';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { ConfigSectionComponent } from './config-section.component';
import { AzurePanelComponent } from './panels/azure-panel.component';
import { CellsPanelComponent } from './panels/cells-panel.component';
import { GeneralParamsPanelComponent } from './panels/general-params-panel.component';
import { GithubCodePanelComponent } from './panels/github-code-panel.component';
import { GithubModelsPanelComponent } from './panels/github-models-panel.component';
import { PromptsPanelComponent } from './panels/prompts-panel.component';
import { RiskMatrixPanelComponent } from './panels/risk-matrix-panel.component';
import { AzureConnectionStore } from './state/azure-connection.store';
import { CellsStore } from './state/cells.store';
import { CodeIndexStore } from './state/code-index.store';
import { CopilotConnectionStore } from './state/copilot-connection.store';
import { GeneralParamsStore } from './state/general-params.store';
import { GithubCodeStore } from './state/github-code.store';
import { PromptList } from './state/prompt-list';
import { RiskMatrixStore } from './state/risk-matrix.store';

type SectionKey = 'azure' | 'githubCode' | 'github' | 'global' | 'cells' | 'risk' | 'prompts' | 'qaPrompts';

const countOf = (rows: unknown[], name: string): string => `${rows.length} ${name}${rows.length === 1 ? '' : 's'}`;

@Component({
  selector: 'app-configuracion',
  imports: [
    ConfirmationModalComponent,
    ConfigSectionComponent,
    AzurePanelComponent,
    GithubCodePanelComponent,
    GithubModelsPanelComponent,
    GeneralParamsPanelComponent,
    CellsPanelComponent,
    RiskMatrixPanelComponent,
    PromptsPanelComponent,
  ],
  providers: [
    AzureConnectionStore,
    GithubCodeStore,
    CodeIndexStore,
    CopilotConnectionStore,
    GeneralParamsStore,
    CellsStore,
    RiskMatrixStore,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './configuracion.component.html',
  styleUrl: './configuracion.component.scss',
})
export class ConfiguracionComponent implements OnInit {
  readonly azure = inject(AzureConnectionStore);
  readonly code = inject(GithubCodeStore);
  readonly copilot = inject(CopilotConnectionStore);
  readonly params = inject(GeneralParamsStore);
  readonly cells = inject(CellsStore);
  readonly risk = inject(RiskMatrixStore);
  readonly codeIndex = inject(CodeIndexStore);
  private readonly route = inject(ActivatedRoute);

  /** Prompts frecuentes de cada agente (botones de su chat), por usuario. */
  readonly huPrompts = new PromptList(inject(HuAgentPromptsService), 'agente de la HU');
  readonly qaPrompts = new PromptList(inject(QaAgentPromptsService), 'Agente de QA');
  readonly promptLists = [this.huPrompts, this.qaPrompts];

  readonly isDisconnectConfirmOpen = signal(false);
  disconnectTarget: 'azure' | 'github' | null = null;
  readonly disconnectConfirmTitle = signal('Confirmar desconexión');
  readonly disconnectConfirmMessage = signal('¿Estás seguro de que deseas desconectar esta integración?');

  /** Solo una sección abierta a la vez. */
  readonly openSection = signal<SectionKey | null>('azure');

  ngOnInit(): void {
    this.azure.fetchConnection();
    this.copilot.fetchGithubConnection();
    this.code.fetchGithubCode();
    this.params.loadGeneralSectionsConfig();
    this.cells.loadCellsConfig();
    this.risk.loadRiskMatrix();
    this.promptLists.forEach((list) => void list.load());
    // Desde el chat de cada agente ("Editar") se llega con ?seccion=prompts o ?seccion=qaPrompts.
    const section = this.route.snapshot.queryParamMap.get('seccion');
    if (section === 'prompts' || section === 'qaPrompts') {
      this.toggleSection(section);
      setTimeout(
        () => document.getElementById(`toggle-${section}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
        100,
      );
    }
  }

  toggleSection(section: SectionKey): void {
    this.openSection.set(this.openSection() === section ? null : section);
  }

  /** Resumen corto que se muestra en la cabecera de cada sección. */
  readonly summaries = computed<Record<SectionKey, string>>(() => ({
    azure: this.azure.connection()?.organization ?? 'Sin configurar',
    githubCode: this.code.githubCode()?.owner ?? 'Sin configurar',
    github: !this.copilot.githubConnection()
      ? 'Sin conectar'
      : this.copilot.githubEnabled()
        ? 'Activo como proveedor'
        : 'Inactivo',
    global: countOf(this.params.teamRows(), 'integrante'),
    cells: countOf(this.cells.cellRows(), 'célula'),
    risk: this.risk.riskMatrix().appCode.trim() || 'Sin configurar',
    prompts: this.huPrompts.summary(),
    qaPrompts: this.qaPrompts.summary(),
  }));

  requestDisconnect(target: 'azure' | 'github'): void {
    this.disconnectTarget = target;
    if (target === 'azure') {
      this.disconnectConfirmTitle.set('Desconectar Azure DevOps');
      this.disconnectConfirmMessage.set('¿Deseas desconectar la integración de Azure DevOps?');
    } else {
      this.disconnectConfirmTitle.set('Desconectar GitHub Models');
      this.disconnectConfirmMessage.set(
        '¿Deseas desconectar la integración de GitHub Models? Se volverá a DeepSeek como proveedor por defecto.',
      );
    }
    this.isDisconnectConfirmOpen.set(true);
  }

  confirmDisconnect(): void {
    const target = this.disconnectTarget;
    this.closeDisconnectConfirm();

    if (target === 'azure') {
      this.azure.disconnect();
    } else if (target === 'github') {
      this.copilot.disconnectGithub();
    }
  }

  closeDisconnectConfirm(): void {
    this.isDisconnectConfirmOpen.set(false);
    this.disconnectTarget = null;
  }
}
