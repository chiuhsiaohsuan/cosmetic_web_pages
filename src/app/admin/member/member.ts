import { fadingNotice } from '../admin-notice';
import { Subscription, take, timeout, throwIfEmpty } from 'rxjs';
import { AdminState, adminReadError } from '../admin-state';
import { Component, signal, computed, ViewChild, ElementRef, DestroyRef, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router } from '@angular/router';

import { AdminMemberService } from '../../services/admin-member';
import { AuthService } from '../../services/auth';
import { SkinAnalysisService, SkinAnalysisRecord } from '../../services/skinAnalysis';
import { ADMIN_TIER_NAMES, MemberTierPanel } from './member-tier-panel';
import { MemberStoredValuePanel } from './member-stored-value-panel';
import { MemberNoShowPanel } from './member-no-show-panel';
import { AdminMemberAnalysis } from './member-analysis';
import { signupSourceLabel } from '../../shared/signup-sources';

@Component({
  selector: 'app-member',

  imports: [AdminState, DatePipe, MemberTierPanel, MemberStoredValuePanel, MemberNoShowPanel, AdminMemberAnalysis],

  templateUrl: './member.html',
  styleUrl: './member.css',
})
export class AdminMemberComponent {
  users = signal<any[]>([]);
  /** 會員列表 or 會員分析. */
  view = signal<'list' | 'analysis'>('list');
  search = signal('');
  loading = signal(false);
  error = signal('');
  needsReview = signal(false);
  /** 註冊問卷 得知管道 (086). */
  readonly sourceLabel = signupSourceLabel;
  readonly uncertainMessage = '操作結果不明，請關閉確認視窗並重新讀取會員列表核對，不要重複提交。';
  private writeError(error: any, fallback: string): string {
    if (error?.status === 0 || error?.error?.code === 'COMMIT_UNKNOWN') {
      this.needsReview.set(true);
      return this.uncertainMessage;
    }
    return fallback;
  }
  /** Admin accounts are always listed first; the rest keep the order the API returned. */
  filteredUsers = computed(() => {
    const q = this.search().trim().toLowerCase();
    const rows = this.users().filter(
      (u) =>
        !q ||
        String(u.id) === q.replace(/^#/, '') ||
        [u.name, u.email, u.phone, u.memberNo].some((v) =>
          String(v || '')
            .toLowerCase()
            .includes(q),
        ),
    );
    return [...rows.filter((u) => u.role === 'admin'), ...rows.filter((u) => u.role !== 'admin')];
  });

  selectedUser = signal<any | null>(null);
  /** 會員等級 (084): 白鑽 when the list has no tier (before 084). */
  tierName(tier?: string | null) { return ADMIN_TIER_NAMES[(tier || 'white') as 'white'] ?? '白鑽會員'; }
  tierChanged(id: number, change: { tier: string; until: string | null }) {
    const apply = (u: any) => (u.id === id ? { ...u, tier: change.tier, tierUntil: change.until } : u);
    this.users.update((rows) => rows.map(apply));
    this.selectedUser.update((u) => (u ? apply(u) : u));
  }

  skinAnalysisRecords = signal<SkinAnalysisRecord[]>([]);

  skinAnalysisLoading = signal(false);

  skinAnalysisError = signal('');

  constructor(
    private adminMemberService: AdminMemberService,
    private authService: AuthService,
    private router: Router,
    private skinAnalysisService: SkinAnalysisService,
  ) {}

  ngOnInit(): void {
    this.loadUsers();
  }

  loadUsers(): void {
    if (this.loading() || this.saving() || (this.needsReview() && this.actionPending())) return;
    this.loading.set(true);
    this.error.set('');

    this.adminMemberService.getUsers().subscribe({
      next: (data) => {
        this.users.set(data);
        this.needsReview.set(false);
        this.loading.set(false);
      },

      error: (error) => {
        this.loading.set(false);
        this.users.set([]);
        this.error.set(adminReadError(error, '會員'));
      },
    });
  }

  @ViewChild('memberDetailDialog', { static: true }) private detailDialog!: ElementRef<HTMLDialogElement>;
  private analysisRequest?: Subscription;
  private detailGeneration = 0;
  private detailCleanup = inject(DestroyRef).onDestroy(() => this.analysisRequest?.unsubscribe());
  showDetail(user: any): void {
    if (this.saving() || this.actionPending()) return;
    this.selectedUser.set({ ...user });
    if (!this.detailDialog.nativeElement.open) this.detailDialog.nativeElement.showModal();
    this.loadAnalysis();
  }
  loadAnalysis(): void {
    const user = this.selectedUser();
    if (!user) return;
    this.analysisRequest?.unsubscribe();
    const generation = ++this.detailGeneration;
    this.skinAnalysisRecords.set([]);
    this.skinAnalysisError.set('');
    this.skinAnalysisLoading.set(true);
    this.analysisRequest = this.skinAnalysisService.getUserAnalysis(user.id)
      .pipe(timeout(15000), take(1), throwIfEmpty())
      .subscribe({
        next: records => {
          if (generation !== this.detailGeneration) return;
          this.skinAnalysisRecords.set(records);
          this.skinAnalysisLoading.set(false);
        },
        error: error => {
          if (generation !== this.detailGeneration) return;
          this.skinAnalysisError.set(adminReadError(error, '肌膚檢測紀錄'));
          this.skinAnalysisLoading.set(false);
        },
      });
  }
  closeDetail(event?: Event): void {
    event?.preventDefault();
    ++this.detailGeneration;
    this.analysisRequest?.unsubscribe();
    this.detailDialog.nativeElement.close();
    this.selectedUser.set(null);
    this.skinAnalysisRecords.set([]);
    this.skinAnalysisError.set('');
    this.skinAnalysisLoading.set(false);
  }

  actionPending = signal<{ user: any; kind: 'status' | 'delete' } | null>(null);
  saving = signal(false);
  actionError = signal('');
  message = fadingNotice();
  @ViewChild('memberActionDialog', { static: true }) private actionDialog!: ElementRef<HTMLDialogElement>;
  @ViewChild('memberListTitle') private listTitle?: ElementRef<HTMLElement>;
  changeStatus(user: any) { this.beginAction(user, 'status'); }
  deleteUser(user: any) { this.beginAction(user, 'delete'); }
  private beginAction(user: any, kind: 'status' | 'delete') {
    if (this.saving() || this.actionPending() || this.selectedUser() || this.loading() || this.needsReview()) return;
    const current = this.users().find(item => item.id === user.id);
    if (!current) return;
    this.actionPending.set({ user: { ...current }, kind });
    this.actionError.set('');
    this.message.set('');
    this.actionDialog.nativeElement.showModal();
  }
  cancelAction(event?: Event) {
    event?.preventDefault();
    if (this.saving()) return;
    this.actionDialog.nativeElement.close();
    this.actionPending.set(null);
    this.actionError.set('');
  }
  confirmAction() {
    const pending = this.actionPending();
    if (!pending || this.saving() || this.loading() || this.needsReview()) return;
    this.saving.set(true);
    this.actionError.set('');
    if (pending.kind === 'delete') this.executeDelete(pending.user);
    else this.executeStatus(pending.user);
  }
  private finishAction(message: string) {
    this.saving.set(false);
    this.message.set(message);
    this.cancelAction();
    this.listTitle?.nativeElement.focus();
  }
  private executeStatus(user: any): void {
    const newStatus = user.status === 'active' ? 'disabled' : 'active';

    this.adminMemberService.updateStatus(user.id, newStatus).subscribe({
      next: () => {
        this.users.update((users) =>
          users.map((item) =>
            item.id === user.id
              ? {
                  ...item,
                  status: newStatus,
                }
              : item,
          ),
        );

        this.finishAction('會員狀態已更新。');
        // 如果停權的是目前登入者
        const currentUser = this.authService.getUser();

        if (newStatus === 'disabled' && currentUser && currentUser.id === user.id) {
          localStorage.removeItem('user');

          localStorage.removeItem('token');

          this.authService.logout();

          window.location.href = '/login';
        }
      },

      error: (error) => {
        console.error('更新會員狀態失敗:', error);

        this.saving.set(false);
        this.actionError.set(this.writeError(error, '更新會員狀態失敗，請確認後重試。'));
      },
    });
  }

  private executeDelete(user: any): void {
    this.adminMemberService.deleteUser(user.id).subscribe({
      next: () => {
        this.users.update((users) => users.filter((item) => item.id !== user.id));
        this.finishAction('會員刪除已完成。');
      },

      error: (error) => {
        console.error('刪除會員失敗:', error);

        this.saving.set(false);
        this.actionError.set(this.writeError(error, '刪除會員失敗，請確認後重試。'));
      },
    });
  }

  getAgeText(value: string): string {
    const map: Record<string, string> = {
      A: '25 歲以下',

      B: '26–35 歲',

      C: '36–45 歲',

      D: '46 歲以上',
    };

    return map[value] ?? value;
  }

  getFeelText(value: string): string {
    const map: Record<string, string> = {
      A: '無特別不適感',

      B: 'T 字部位出油',

      C: '容易緊繃乾燥',

      D: '全臉容易出油',

      E: '容易泛紅或刺癢',
    };

    return map[value] ?? value;
  }

  getProblemText(value: string): string {
    const map: Record<string, string> = {
      A: '乾燥缺水 / 粗糙',

      B: '出油 / 毛孔明顯',

      C: '暗沉 / 膚色不均',

      D: '細紋 / 彈性下降',

      E: '敏感泛紅 / 不穩定',
    };

    return map[value] ?? value;
  }

  getRoutineText(value: string): string {
    const map: Record<string, string> = {
      A: '卸妝產品',

      B: '化妝水',

      C: '乳霜',

      D: '防曬產品',

      E: '潔顏產品',

      F: '乳液',

      G: '面膜',

      H: '精華液',
    };

    return map[value] ?? value;
  }
}
