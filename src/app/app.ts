import { Component, DOCUMENT, inject } from '@angular/core';
import { DialogHost } from './shared/dialog';
import { RouterOutlet } from '@angular/router';
import { AuthService } from './services/auth';
import { installFormGuard } from './shared/form-guard';



@Component({
  selector: 'app-root',
  imports: [RouterOutlet, DialogHost],
  templateUrl: './app.html',
  styleUrl: './app.css'
})
export class App {
  constructor(private authService: AuthService) {
    this.authService.checkLogin();
    // Every form: no submit while a field is empty or wrong; jump to the first such field.
    installFormGuard(inject(DOCUMENT));
  }
}
