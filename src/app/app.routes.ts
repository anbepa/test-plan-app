// src/app/app.routes.ts
import { Routes } from '@angular/router';
import { authGuard } from '@core/auth/guards/auth.guard';
import { guestGuard } from '@core/auth/guards/guest.guard';
import { EXECUTION_ROUTES } from '@modules/execution/execution.routes';
import { HU_AGENT_ROUTES } from '@modules/hu-agent/hu-agent.routes';
import { PLAN_GENERATOR_ROUTES } from '@modules/plan-generator/plan-generator.routes';
import { PLAN_VIEWER_ROUTES } from '@modules/plan-viewer/plan-viewer.routes';
import { SETTINGS_ROUTES } from '@modules/settings/settings.routes';
import { WELCOME_ROUTES } from '@modules/welcome/welcome.routes';

export const routes: Routes = [
  {
    path: 'auth',
    loadComponent: () => import('@core/auth/ui/auth-ui.component').then((m) => m.AuthUiComponent),
    title: 'Autenticación',
    canActivate: [guestGuard],
  },
  {
    path: '',
    redirectTo: 'welcome',
    pathMatch: 'full',
  },
  ...WELCOME_ROUTES,
  ...PLAN_GENERATOR_ROUTES,
  ...PLAN_VIEWER_ROUTES,
  ...HU_AGENT_ROUTES,
  ...EXECUTION_ROUTES,
  ...SETTINGS_ROUTES,
  {
    path: 'agente-qa',
    loadChildren: () => import('@modules/qa-agent/qa-agent.routes').then((m) => m.QA_AGENT_ROUTES),
    canActivate: [authGuard],
  },
  {
    path: '**',
    redirectTo: 'generator',
  },
];
