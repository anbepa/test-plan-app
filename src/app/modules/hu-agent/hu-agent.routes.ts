import { Routes } from '@angular/router';
import { authGuard } from '@core/auth/guards/auth.guard';

export const HU_AGENT_ROUTES: Routes = [
  {
    path: 'viewer/hu-scenarios',
    loadComponent: () =>
      import('./hu-scenarios-view/hu-scenarios-view.component').then((m) => m.HuScenariosViewComponent),
    title: 'Escenarios de prueba por HU',
    canActivate: [authGuard],
  },
];
