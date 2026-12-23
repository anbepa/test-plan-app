import { Routes } from '@angular/router';
import { authGuard } from '@core/auth/guards/auth.guard';

export const WELCOME_ROUTES: Routes = [
  {
    path: 'welcome',
    loadComponent: () => import('./welcome.component').then((m) => m.WelcomeComponent),
    title: 'Bienvenido',
    canActivate: [authGuard],
  },
];
