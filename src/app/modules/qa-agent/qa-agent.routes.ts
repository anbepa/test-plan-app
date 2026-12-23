import { Routes } from '@angular/router';

/** Rutas de la feature (se cargan bajo demanda desde `app.routes.ts`). */
export const QA_AGENT_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./qa-agent-page/qa-agent-page.component').then((m) => m.QaAgentPageComponent),
    title: 'Agente de QA',
  },
];
