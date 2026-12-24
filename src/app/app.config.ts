import { ApplicationConfig, ErrorHandler, LOCALE_ID, provideZoneChangeDetection } from '@angular/core';
import { provideHttpClient, withInterceptors, withInterceptorsFromDi, withFetch } from '@angular/common/http';
import {
  provideRouter,
  withInMemoryScrolling,
  withComponentInputBinding,
  withNavigationErrorHandler,
} from '@angular/router';
import { AppErrorHandler, onNavigationError } from '@core/services/app-error-handler';
import { routes } from './app.routes';
import { authInterceptor } from '@core/http/auth.interceptor';
import { provideSupabaseData } from '@infrastructure/driven-adapters/supabase/data.providers';
import { provideSupabaseAuth } from '@infrastructure/driven-adapters/supabase-auth/supabase-auth.gateway';

export const appConfig: ApplicationConfig = {
  providers: [
    // HttpClient con fetch; authInterceptor pone el token en las llamadas a la API propia que no lo traen.
    provideHttpClient(withInterceptors([authInterceptor]), withInterceptorsFromDi(), withFetch()),
    // Configura el enrutador
    provideZoneChangeDetection({ eventCoalescing: true }),
    { provide: ErrorHandler, useClass: AppErrorHandler },
    // Fechas y números con formato de Colombia (pipes date, number y percent).
    { provide: LOCALE_ID, useValue: 'es-CO' },
    provideRouter(
      routes,
      withComponentInputBinding(),
      withNavigationErrorHandler(onNavigationError),
      withInMemoryScrolling({ anchorScrolling: 'enabled', scrollPositionRestoration: 'enabled' }),
    ),
    // Puertos de datos → adaptadores Supabase (en la migración: adaptadores HTTP del BFF).
    provideSupabaseData(),
    provideSupabaseAuth(),
  ],
};
