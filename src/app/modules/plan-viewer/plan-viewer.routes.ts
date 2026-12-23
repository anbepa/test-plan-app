import { Routes } from '@angular/router';
import { authGuard } from '@core/auth/guards/auth.guard';

export const PLAN_VIEWER_ROUTES: Routes = [
  {
    path: 'viewer',
    loadComponent: () => import('./test-plan-viewer.component').then((m) => m.TestPlanViewerComponent),
    title: 'Gestor de planes de prueba',
    canActivate: [authGuard],
  },
  {
    path: 'viewer/general-sections/:id',
    loadComponent: () =>
      import('./general-sections-view/general-sections-view.component').then((m) => m.GeneralSectionsViewComponent),
    title: 'Secciones Generales del Plan',
    canActivate: [authGuard],
  },
  {
    path: 'viewer/risk-strategy/:id',
    loadComponent: () =>
      import('./risk-strategy-view/risk-strategy-view.component').then((m) => m.RiskStrategyViewComponent),
    title: 'Riesgos Para la Estrategia de Pruebas',
    canActivate: [authGuard],
  },
  {
    path: 'preview/:id',
    loadComponent: () =>
      import('./test-plan-preview/test-plan-preview.component').then((m) => m.TestPlanPreviewComponent),
    title: 'Previsualizar Test Plan',
    canActivate: [authGuard],
  },
];
