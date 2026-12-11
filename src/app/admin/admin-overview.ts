import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AdminIcon } from './admin-icon';
import { ADMIN_GROUPS } from './admin-navigation';
import { AdminTodos } from './admin-todos';
import { CommerceAdminApi } from './commerce/commerce-admin-api';
import { healthProblems } from './commerce/commerce-health';

@Component({
  selector: 'app-admin-overview',
  imports: [RouterLink, AdminIcon],
  templateUrl: './admin-overview.html',
  styleUrl: './admin-overview.css',
})
export class AdminOverview {
  private readonly commerce = inject(CommerceAdminApi);
  readonly today = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date());
  // Every admin page appears here, grouped like the sidebar (the overview itself is excluded).
  readonly groups = ADMIN_GROUPS.slice(1);
  /** 今日待辦: shared with the sidebar numbers (read afresh each time this page opens). */
  private readonly todoCounts = inject(AdminTodos);
  readonly todos = this.todoCounts.todos;

  /** 系統狀態 problems (background worker, LINE quota); empty when fine or when it cannot be read. */
  readonly problems = signal<string[]>([]);

  async ngOnInit() {
    Promise.resolve().then(() => this.commerce.health()).then((h) => this.problems.set(healthProblems(h)), () => undefined);
    await this.todoCounts.refresh(true);
  }
}
