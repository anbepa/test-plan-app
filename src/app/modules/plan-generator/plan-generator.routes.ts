import { Routes } from '@angular/router';
import { authGuard } from '@core/auth/guards/auth.guard';

export const PLAN_GENERATOR_ROUTES: Routes = [
  {
    path: 'generator',
    loadComponent: () =>
      import('./test-plan-generator/test-plan-generator.component').then((m) => m.TestPlanGeneratorComponent),
    title: 'Generador de planes de prueba',
    canActivate: [authGuard],
  },
  {
    path: 'refiner',
    loadComponent: () =>
      import('./test-case-refiner/test-case-refiner.component').then((m) => m.TestCaseRefinerComponent),
    title: 'Editar / Refinar Casos de Prueba',
    canActivate: [authGuard],
  },
];
