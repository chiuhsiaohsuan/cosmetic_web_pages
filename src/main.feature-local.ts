// Local synthetic acceptance build only; production providers remain unchanged.
import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { MEMBER_FEATURES } from './app/member/member-api';

bootstrapApplication(App, {
  ...appConfig,
  providers: [...appConfig.providers, {
    provide: MEMBER_FEATURES,
    useValue: { profile: true, addresses: true, emailChange: false, orderSnapshots: true },
  }],
}).catch(err => console.error(err));
