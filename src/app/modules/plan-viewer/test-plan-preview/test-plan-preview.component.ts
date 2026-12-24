import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  OnInit,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { ActivatedRoute, Router } from '@angular/router';
import { DatabaseService, DbTestPlanWithRelations } from '@domain/usecases/data/database.service';
import { GeneralSectionsConfigService } from '@domain/usecases/settings-sync/general-sections-config.service';
import { HUData } from '@domain/models/hu-data.model';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { PlanExportModalComponent } from '@shared/components/plan-export-modal/plan-export-modal.component';
import { logError } from '@shared/utils/log-error';

@Component({
  selector: 'app-test-plan-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [PlanExportModalComponent],
  templateUrl: './test-plan-preview.component.html',
  styleUrls: ['./test-plan-preview.component.scss'],
  host: {
    'document:click': 'onDocumentClick($event)',
  },
})
export class TestPlanPreviewComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  private route = inject(ActivatedRoute);
  private destroyRef = inject(DestroyRef);
  private router = inject(Router);
  private databaseService = inject(DatabaseService);
  private mapper = inject(TestPlanMapperService);
  private generalSectionsConfig = inject(GeneralSectionsConfigService);

  testPlanId: string | null = null;
  testPlan: DbTestPlanWithRelations | null = null;
  huList: HUData[] = [];
  previewHtmlContent: string = '';
  isLoading: boolean = true;
  errorMessage: string = '';
  exportMenuOpen: boolean = false;
  showExportModal: boolean = false;

  // Propiedades con fallback a configuración global
  repositoryLink: string = '';
  teamContent: string = '';

  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      this.testPlanId = params.get('id');
      if (this.testPlanId) {
        this.loadTestPlan(this.testPlanId);
      } else {
        this.errorMessage = 'ID de plan de pruebas no válido.';
        this.isLoading = false;
        this.cdr.markForCheck();
      }
    });
  }

  async loadTestPlan(id: string) {
    // Muestra al instante la última versión cargada del plan y la actualiza por detrás.
    const cached = this.databaseService.getCachedTestPlan(id);
    if (cached) await this.applyPlan(cached);
    this.isLoading = !cached;
    this.cdr.markForCheck();
    try {
      const plan = await this.databaseService.getTestPlanById(id);
      if (plan) {
        await this.applyPlan(plan);
      } else {
        this.errorMessage = 'Plan de pruebas no encontrado.';
      }
    } catch (error) {
      logError('Error loading test plan', error);
      this.errorMessage = 'Error al cargar el plan de pruebas.';
    } finally {
      this.isLoading = false;
      this.cdr.markForCheck();
    }
  }

  private async applyPlan(plan: any): Promise<void> {
    this.testPlan = plan;
    // Convertir UserStories a HUData usando el mapper centralizado
    this.huList = this.mapper.mapDbTestPlanToHUList(plan);
    // Preferir config global, caer a plan solo si config global está vacía
    const config = await this.generalSectionsConfig.ready();
    this.repositoryLink = config.repositoryLink || plan.repository_link || '';
    this.teamContent = config.teamContent || plan.team || '';
    this.generatePreview();
  }

  generatePreview(): void {
    if (!this.testPlan) return;

    let html = `<h1>Plan de Pruebas: ${this.testPlan.title}</h1>\n\n`;

    // Repositorio
    html += `<p><strong>Repositorio:</strong> ${this.repositoryLink || 'No especificado'}</p>\n\n`;

    // 1. ALCANCE
    html += `<h2>1. ALCANCE</h2>\n`;
    this.huList.forEach((hu) => {
      // data-azure-hu: al enviar a Azure DevOps el backend lo convierte en
      // mención de work item (#ID), que Azure muestra como ficha con título y estado.
      html += `<p><strong>HU <span data-azure-hu="${hu.id}">${hu.id}</span></strong></p>\n`;
      if (hu.generatedScope) {
        html += `<p>${hu.generatedScope}</p>\n`;
      } else {
        html += `<p>No se generó alcance para esta HU.</p>\n`;
      }
      html += `\n`;
    });

    // 2. Fuera de Alcance
    html += `<h2>2. Fuera de Alcance</h2>\n`;
    html += `<p>${this.testPlan.out_of_scope || 'No especificado'}</p>\n\n`;

    // 3. Estrategia
    html += `<h2>3. Estrategia</h2>\n`;
    html += `<p>${this.testPlan.strategy || 'No especificada'}</p>\n\n`;

    // 4. Casos de Prueba
    html += `<h2>4. Casos de Prueba</h2>\n`;
    this.huList.forEach((hu) => {
      html += `<h3><span data-azure-hu="${hu.id}">ID ${hu.id}: ${hu.title}</span></h3>\n`;

      if (hu.detailedTestCases && hu.detailedTestCases.length > 0) {
        html += `<ul>\n`;
        hu.detailedTestCases.forEach((tc) => {
          html += `<li>${tc.title}</li>\n`;
        });
        html += `</ul>\n`;
      } else {
        html += `<p>No hay casos de prueba para esta HU.</p>\n`;
      }
      html += `\n`;
    });

    // 5. Limitaciones
    html += `<h2>5. Limitaciones</h2>\n`;
    html += `<p>${this.testPlan.limitations || 'No especificadas'}</p>\n\n`;

    // 6. Supuestos
    html += `<h2>6. Supuestos</h2>\n`;
    html += `<p>${this.testPlan.assumptions || 'No especificados'}</p>\n\n`;

    // 7. Equipo de trabajo
    html += `<h2>7. Equipo de trabajo</h2>\n`;
    html += this.buildTeamTableHtml(this.teamContent);

    this.previewHtmlContent = html;
  }

  /**
   * Convierte el contenido del equipo (una persona por línea con formato
   * "Rol – Empresa: Nombre") en una tabla de dos columnas (Rol | Nombre).
   * Si una línea no tiene el separador esperado, se muestra completa en la
   * columna de rol para no perder información.
   */
  private buildTeamTableHtml(content: string): string {
    const raw = (content || '').trim();
    if (!raw) {
      return `<p>No especificado</p>\n\n`;
    }

    const rows = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        // Separar por el ÚLTIMO ": " para que "Rol – Empresa" quede completo a la izquierda.
        const idx = line.lastIndexOf(':');
        if (idx === -1) {
          return { role: line, name: '' };
        }
        const role = line.slice(0, idx).trim();
        const name = line.slice(idx + 1).trim();
        return { role, name };
      });

    let table = `<table class="team-table" border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;width:100%;">\n`;
    table += `<thead><tr><th style="border:1px solid #000;padding:6px 10px;text-align:left;">Rol</th><th style="border:1px solid #000;padding:6px 10px;text-align:left;">Nombre</th></tr></thead>\n`;
    table += `<tbody>\n`;
    for (const r of rows) {
      table += `<tr><td style="border:1px solid #000;padding:6px 10px;">${r.role}</td><td style="border:1px solid #000;padding:6px 10px;">${r.name}</td></tr>\n`;
    }
    table += `</tbody>\n</table>\n\n`;
    return table;
  }

  openExportModal(): void {
    this.showExportModal = true;
  }

  closeExportModal(): void {
    this.showExportModal = false;
  }

  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.export-dropdown')) {
      this.exportMenuOpen = false;
    }
  }

  goBack(): void {
    this.goToPlanDetail();
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    if (this.testPlanId) {
      this.router.navigate(['/viewer'], {
        queryParams: { id: this.testPlanId },
      });
      return;
    }

    this.router.navigate(['/viewer']);
  }

  goToCurrentPage(): void {
    if (!this.testPlanId) return;

    this.router.navigate(['/preview', this.testPlanId]);
  }
}
