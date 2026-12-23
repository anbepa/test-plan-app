import { Routes } from '@angular/router';
import { authGuard } from '@core/auth/guards/auth.guard';

export const EXECUTION_ROUTES: Routes = [
  {
    path: 'viewer/test-runs',
    loadComponent: () => import('./test-runs/test-runs.component').then((m) => m.TestRunsComponent),
    title: 'Test Runs',
    canActivate: [authGuard],
  },
  {
    path: 'viewer/execute-plan',
    loadComponent: () => import('./plan-execution/plan-execution.component').then((m) => m.PlanExecutionComponent),
    title: 'Ejecutar Plan de Pruebas',
    canActivate: [authGuard],
  },
  {
    path: 'manual-execution',
    loadComponent: () =>
      import('./manual-execution/manual-execution.component').then((m) => m.ManualExecutionComponent),
    title: 'Ejecución Manual',
    canActivate: [authGuard],
  },
];
