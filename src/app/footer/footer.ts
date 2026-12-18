import { Component, inject } from '@angular/core';
import { RouterLink } from "@angular/router";
import { Analytics } from '../shared/analytics';

@Component({
  selector: 'app-footer',
  imports: [RouterLink],
  templateUrl: './footer.html',
  styleUrl: './footer.css',
})
export class Footer {
  /** 流量分析: the「Cookie 設定」link shows while analytics is on. */
  analytics = inject(Analytics);
}
