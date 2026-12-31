import { ApplicationConfig, ErrorHandler, provideBrowserGlobalErrorListeners } from '@angular/core';
import { ClientErrorReporter } from './shared/client-errors';
import { provideRouter, withInMemoryScrolling, withNavigationErrorHandler } from '@angular/router';
import { reloadForStaleChunk } from './shared/stale-chunk';
import { provideHttpClient, withInterceptors } from '@angular/common/http';

import { routes } from './app.routes';
import { imageUploadInterceptor } from './shared/image-upload';

import { authInterceptor } 
from './auth-interceptor';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: ErrorHandler, useClass: ClientErrorReporter },
    provideRouter(
      routes,
      withInMemoryScrolling({
        scrollPositionRestoration: 'top',
        anchorScrolling: 'enabled',
      }),
      withNavigationErrorHandler((e) => { reloadForStaleChunk(e); })
    ),
    provideHttpClient(
      withInterceptors([authInterceptor, imageUploadInterceptor]))
  ]
};