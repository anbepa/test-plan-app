import { Routes } from '@angular/router';
import { QA_AGENT_PROVIDERS } from './qa-agent.providers';

/** Rutas de la feature (se cargan bajo demanda desde `app.routes.ts`). */
export const QA_AGENT_ROUTES: Routes = [
  {
    path: '',
    providers: QA_AGENT_PROVIDERS,
    loadComponent: () => import('./qa-agent-page/qa-agent-page.component').then((m) => m.QaAgentPageComponent),
    title: 'Agente de QA',
  },
];
