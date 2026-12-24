import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { ActivatedRoute } from '@angular/router';

import { ConfigSectionComponent } from './config-section.component';
import { AzurePanelComponent } from './panels/azure-panel.component';
import { GithubCodePanelComponent } from './panels/github-code-panel.component';
import { GithubModelsPanelComponent } from './panels/github-models-panel.component';
import { GeneralParamsPanelComponent } from './panels/general-params-panel.component';
import { CellsPanelComponent } from './panels/cells-panel.component';
import { RiskMatrixPanelComponent } from './panels/risk-matrix-panel.component';
import { PromptsPanelComponent } from './panels/prompts-panel.component';
import { PromptsState } from './state/prompts.state';

type SectionKey = 'azure' | 'githubCode' | 'github' | 'global' | 'cells' | 'risk' | 'prompts' | 'qaPrompts';

@Component({
  selector: 'app-configuracion',
  standalone: true,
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
  templateUrl: './configuracion.component.html',
  styleUrl: './configuracion.component.scss',
})
export class ConfiguracionComponent extends PromptsState implements OnInit, OnDestroy {
  private route = inject(ActivatedRoute);

  isDisconnectConfirmOpen = false;
  disconnectTarget: 'azure' | 'github' | null = null;
  disconnectConfirmTitle = 'Confirmar desconexión';
  disconnectConfirmMessage = '¿Estás seguro de que deseas desconectar esta integración?';

  accordionOpen: Record<SectionKey, boolean> = {
    azure: true,
    risk: false,
    githubCode: false,
    github: false,
    global: false,
    cells: false,
    prompts: false,
    qaPrompts: false,
  };

  ngOnInit(): void {
    this.fetchConnection();
    this.fetchGithubConnection();
    this.fetchGithubCode();
    this.loadGeneralSectionsConfig();
    this.loadCellsConfig();
    this.loadRiskMatrix();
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

  ngOnDestroy(): void {
    this.stopGithubPolling();
    this.generalSubs.forEach((sub) => sub.unsubscribe());
  }

  toggleSection(section: SectionKey): void {
    const shouldOpen = !this.accordionOpen[section];

    (Object.keys(this.accordionOpen) as SectionKey[]).forEach((key) => (this.accordionOpen[key] = false));

    this.accordionOpen[section] = shouldOpen;
  }

  /** Resumen corto que se muestra en la cabecera de cada sección. */
  sectionSummary(section: SectionKey): string {
    switch (section) {
      case 'azure':
        return this.connection ? this.connection.organization : 'Sin configurar';
      case 'githubCode':
        return this.githubCode ? this.githubCode.owner : 'Sin configurar';
      case 'github':
        return this.githubConnection ? (this.githubEnabled ? 'Activo como proveedor' : 'Inactivo') : 'Sin conectar';
      case 'global':
        return `${this.teamRows.length} integrante${this.teamRows.length === 1 ? '' : 's'}`;
      case 'cells':
        return `${this.cellRows.length} célula${this.cellRows.length === 1 ? '' : 's'}`;
      case 'risk':
        return this.riskMatrix.appCode.trim() ? this.riskMatrix.appCode.trim() : 'Sin configurar';
      case 'prompts':
        return this.huPrompts.summary;
      case 'qaPrompts':
        return this.qaPrompts.summary;
      default:
        return '';
    }
  }

  requestDisconnect(target: 'azure' | 'github'): void {
    this.disconnectTarget = target;
    if (target === 'azure') {
      this.disconnectConfirmTitle = 'Desconectar Azure DevOps';
      this.disconnectConfirmMessage = '¿Deseas desconectar la integración de Azure DevOps?';
    } else {
      this.disconnectConfirmTitle = 'Desconectar GitHub Models';
      this.disconnectConfirmMessage =
        '¿Deseas desconectar la integración de GitHub Models? Se volverá a DeepSeek como proveedor por defecto.';
    }
    this.isDisconnectConfirmOpen = true;
  }

  confirmDisconnect(): void {
    const target = this.disconnectTarget;
    this.closeDisconnectConfirm();

    if (target === 'azure') {
      this.disconnect();
    } else if (target === 'github') {
      this.disconnectGithub();
    }
  }

  closeDisconnectConfirm(): void {
    this.isDisconnectConfirmOpen = false;
    this.disconnectTarget = null;
  }
}
