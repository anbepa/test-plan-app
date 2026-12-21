import { ApplicationConfig, provideZoneChangeDetection } from '@angular/core';
import { provideHttpClient, withInterceptors, withInterceptorsFromDi, withFetch } from '@angular/common/http';
import { provideRouter, withInMemoryScrolling, withComponentInputBinding } from '@angular/router';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { routes } from './app.routes';
import { authInterceptor } from '@core/http/auth.interceptor';
import { provideSupabaseData } from '@core/data/supabase/data.providers';
import { provideSupabaseAuth } from '@core/auth/supabase/supabase-auth.gateway';

export const appConfig: ApplicationConfig = {
  providers: [
    // HttpClient con fetch; authInterceptor pone el token en las llamadas a la API propia que no lo traen.
    provideHttpClient(withInterceptors([authInterceptor]), withInterceptorsFromDi(), withFetch()),
    // Configura el enrutador
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(
      routes,
      withComponentInputBinding(),
      withInMemoryScrolling({ anchorScrolling: 'enabled', scrollPositionRestoration: 'enabled' }),
    ),
    // Deshabilita las animaciones para evitar dependencia de @angular/animations
    provideNoopAnimations(),
    // Puertos de datos → adaptadores Supabase (en la migración: adaptadores HTTP del BFF).
    ...provideSupabaseData(),
    ...provideSupabaseAuth(),
  ],
};
