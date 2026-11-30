import { CanDeactivateFn } from '@angular/router';

export const productChangesGuard: CanDeactivateFn<{ canDeactivate(): boolean }> =
  component => component.canDeactivate();
