import { CanDeactivateFn } from '@angular/router';

export const productChangesGuard: CanDeactivateFn<{ canDeactivate(): boolean | Promise<boolean> }> =
  component => component.canDeactivate();
