import { registerLocaleData } from '@angular/common';
import localeEsCo from '@angular/common/locales/es-CO';
import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { AppComponent } from './app/app.component';
import { logError } from './app/shared/utils/log-error';

registerLocaleData(localeEsCo);

bootstrapApplication(AppComponent, appConfig).catch((error) => logError('La aplicación no pudo iniciar', error));
