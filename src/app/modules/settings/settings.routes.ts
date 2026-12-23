import { Routes } from '@angular/router';
import { authGuard } from '@core/auth/guards/auth.guard';

export const SETTINGS_ROUTES: Routes = [
  {
    path: 'configuracion',
    loadComponent: () => import('./configuracion/configuracion.component').then((m) => m.ConfiguracionComponent),
    title: 'Configuración',
    canActivate: [authGuard],
  },
];
