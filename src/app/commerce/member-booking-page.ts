import { Component, computed, inject, signal, ElementRef, ViewChild, DestroyRef, DOCUMENT } from '@angular/core';
import { focusField } from '../shared/form-guard';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink, ActivatedRoute, Router } from '@angular/router';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, timeout } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { LIFF_BOOKING_CLIENT } from './liff-booking-client';
import { OrderNoPipe, orderRef } from '../shared/order-no';
@Component({
  selector: 'app-member-booking',
  imports: [OrderNoPipe, DatePipe, FormsModule, RouterLink, NgTemplateOutlet],
  templateUrl: './member-booking-page.html',
  styleUrl: './member-booking-page.css',
})
export class MemberBookingPage {
  @ViewChild('bookingHistory') private bookingHistory?: ElementRef<HTMLElement>;
  viewHistory() {
    if (this.hasPendingRequest()) this.historyStatus.set('pending');
    if(this.treatmentsMode){this.navigateScreen('history');return;}
    const target = this.bookingHistory?.nativeElement;
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private doc = inject(DOCUMENT);
  private destroyRef = inject(DestroyRef);
  screen = signal<'overview'|'reserve'|'history'>('overview');
  historyOrderId = signal('');
  navigateScreen(view:'overview'|'reserve'|'history',orderId='') {
    if(this.busy()||this.unknown())return;
    this.screen.set(view);this.historyOrderId.set(orderId);
    this.cancelTarget.set(null);
    void this.router.navigate([], {relativeTo:this.route,queryParams:{view:view==='overview'?null:view,orderId:orderId||null},queryParamsHandling:'merge',fragment:undefined});
    window.scrollTo({top:0,behavior:'instant'});
  }
  private line = inject(LIFF_BOOKING_CLIENT);
  readonly liffMode = inject(ActivatedRoute).snapshot.data['liff'] === true;
  readonly treatmentsMode = inject(ActivatedRoute).snapshot.data['treatments'] === true;
  treatments = signal<any[]>([]);
  treatmentTab = signal('available');
  private treatmentTabInitialized = false;
  readonly treatmentTabs = [{id:'available',label:'可預約'},{id:'pending',label:'待確認'},{id:'scheduled',label:'已預約'},{id:'completed',label:'已完成'},{id:'all',label:'全部療程'}];
  /** 包堂: sessions still to book (a finished session leaves the appointment 'completed' until the next one is booked). */
  private sessionsLeft(o:any){const s=o?.sessions;return !!s&&s.total>1&&s.used<s.total;}
  /** 包堂 progress, e.g. 第 2 / 5 堂 (the session being booked or done next); '' for 單堂. */
  sessionText(o:any){const s=o?.sessions;if(!s||s.total<=1)return '';return s.used>=s.total?'共 '+s.total+' 堂・已全部完成':'第 '+Math.min(s.used+1,s.total)+' / '+s.total+' 堂';}
  treatmentState(o:any):string {
    if(o.appointment_status==='completed'&&!this.sessionsLeft(o))return 'completed';
    if(o.appointment_status==='scheduled')return 'scheduled';
    if(this.requests().some(r=>String(r.order_id)===String(o.order_id)&&r.status==='pending'))return 'pending';
    if(this.orders().some(r=>String(r.id)===String(o.order_id)))return 'available';
    return 'unavailable';
  }
  visibleTreatments = computed(()=>this.treatments().filter(o=>this.treatmentTab()==='all'||this.treatmentState(o)===this.treatmentTab()));
  activeTreatments = computed(()=>this.treatments().filter(o=>this.treatmentState(o)!=='completed'));
  nextTreatment = computed(()=>this.activeTreatments().filter(o=>o.appointment_status==='scheduled'&&o.starts_at&&Date.parse(o.starts_at)>Date.now()).sort((a,b)=>Date.parse(a.starts_at)-Date.parse(b.starts_at))[0]);
  treatmentName(o:any) {return this.orders().find(r=>String(r.id)===String(o.order_id))?.name || '療程訂單 '+orderRef(o);}
  async openTreatment(o:any) {
    if(this.busy()||this.unknown()||this.refreshRequired())return;
    if(this.treatmentState(o)==='available') {
      this.navigateScreen('reserve',String(o.order_id));
      this.orderId=String(o.order_id);await this.chooseOrder();
      document.querySelector('#selection-title')?.scrollIntoView({block:'start',behavior:'smooth'});
    } else {
      this.navigateScreen('history',String(o.order_id));this.historyStatus.set(this.treatmentState(o)==='pending'?'pending':'approved');
    }
  }
  private base = environment.apiUrl + '/commerce/booking-requests';
  private liffId = '';
  /** 「LINE 預約」 shortcut: only when the server has LINE booking switched on with a LIFF app (it used to be a fixed test link). */
  readonly lineBookingUrl = signal('');
  enabled = signal(false);
  liffEnabled = signal(false);
  lineReady = signal(false);
  lineReauthRequired = signal(false);
  lineProgress = signal('');
  busy = signal(false);
  unknown = signal(false);
  error = signal('');
  notice = signal('');
  refreshRequired = signal(false);
  capabilityLoaded = signal(false);
  dataLoaded = signal(false);
  cancelTarget = signal<string | null>(null);
  orders = signal<any[]>([]);
  slots = signal<any[]>([]);
  requests = signal<any[]>([]);
  readonly historyFilters = [
    { value: 'pending', label: '待確認' },
    { value: 'approved', label: '已確認' },
    { value: 'cancelled', label: '已取消' },
    { value: 'expired', label: '已到期' },
    { value: 'rejected', label: '未通過' },
    { value: 'all', label: '全部' },
  ] as const;
  historyStatus = signal<string>('pending');
  filteredRequests = computed(() => this.requests().filter(r => (!this.treatmentsMode||!this.historyOrderId()||String(r.order_id)===this.historyOrderId())&&(this.historyStatus() === 'all' || r.status === this.historyStatus())));
  historyCounts = computed(() => Object.fromEntries(this.historyFilters.map(f => [f.value, this.requests().filter(r => (!this.treatmentsMode||!this.historyOrderId()||String(r.order_id)===this.historyOrderId())&&(f.value === 'all' || r.status === f.value)).length])));
  selectedStatusLabel = computed(() => this.historyFilters.find(f => f.value === this.historyStatus())?.label || '');
  orderId = '';
  slotId = '';
  // 會員線上改期 / 取消 (090): until changeHours before a confirmed appointment; 0 = contact the shop.
  changeHours = signal(0);
  changeTarget = signal<{ orderId: string; mode: 'reschedule' | 'cancel' } | null>(null);
  changeSlots = signal<any[]>([]);
  changeSlotId = '';
  canChange(o: any) { const h = this.changeHours(); return h > 0 && o?.appointment_status === 'scheduled' && !!o.starts_at && Date.parse(o.starts_at) - Date.now() >= h * 3600000; }
  upcoming(o: any) { return !!o?.starts_at && Date.parse(o.starts_at) > Date.now(); }
  /** A 改期申請 waiting for the shop (the confirmed time stays until then). */
  pendingChange(o: any) { return this.requests().find((r) => String(r.order_id) === String(o?.order_id) && r.status === 'pending'); }
  /** The treatment whose confirmed appointment a history card shows (only its newest approved request). */
  scheduledFor(r: any) { return r?.status === 'approved' && r.appointment_state === 'scheduled' ? this.treatments().find((o) => String(o.order_id) === String(r.order_id) && o.appointment_status === 'scheduled') : undefined; }
  isChanging(o: any, mode: 'reschedule' | 'cancel') { const t = this.changeTarget(); return !!t && t.orderId === String(o?.order_id) && t.mode === mode; }
  closeChange() { this.changeTarget.set(null); this.changeSlots.set([]); this.changeSlotId = ''; }
  async startReschedule(o: any) {
    if (this.busy() || this.unknown() || this.refreshRequired()) return;
    this.changeTarget.set({ orderId: String(o.order_id), mode: 'reschedule' }); this.changeSlots.set([]); this.changeSlotId = '';
    this.busy.set(true); this.error.set('');
    try { this.changeSlots.set((await this.read<any>('/orders/' + encodeURIComponent(String(o.order_id)) + '/slots?reschedule=1')).items); }
    catch (e) { this.feedback(e); } finally { this.busy.set(false); }
  }
  startCancel(o: any) { if (!this.busy() && !this.unknown()) { this.changeSlots.set([]); this.changeTarget.set({ orderId: String(o.order_id), mode: 'cancel' }); } }
  async submitReschedule(o: any) {
    if (!this.changeSlotId) { this.error.set('請選擇新的到訪時段。'); return; }
    const body = { orderId: String(o.order_id), slotId: this.changeSlotId, reschedule: true };
    this.closeChange();
    return this.mutate('', body);
  }
  cancelAppointment(o: any) {
    const body = { expectedVersion: o.appointment_version, orderId: String(o.order_id) };
    this.closeChange();
    return this.mutate('/appointments/' + encodeURIComponent(String(o.order_id)) + '/cancel', { expectedVersion: body.expectedVersion }, body.orderId);
  }
  pendingKey: string | null = null;
  hasPendingRequest = computed(() => this.requests().some((r) => r.status === 'pending'));
  selectedOrder() {
    return this.orders().find((o) => String(o.id) === String(this.orderId));
  }
  selectedSlot() {
    return this.slots().find((s) => String(s.id) === String(this.slotId));
  }
  weekday(value: string) {
    return new Intl.DateTimeFormat('zh-TW', { weekday: 'long', timeZone: 'Asia/Taipei' }).format(
      new Date(value),
    );
  }
  ngOnInit() {
    if(this.treatmentsMode)this.route.queryParamMap?.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params=>{
      const view=params.get('view');this.screen.set(view==='reserve'||view==='history'?view:'overview');
      const id=params.get('orderId')||'';this.historyOrderId.set(/^[1-9]\d{0,19}$/.test(id)?id:'');
    });
    void this.load();
  }
  /** A card's badge: an approved request whose appointment was later cancelled or moved says so (090). */
  requestLabel(r: any) { return r?.status === 'approved' && r.appointment_state === 'cancelled' ? '預約已取消' : r?.status === 'approved' && r.appointment_state === 'moved' ? '已改期' : r?.reschedule_from ? '改期確認中' : this.statusLabel(r?.status); }
  statusLabel(s: string) {
    return (
      (
        {
          pending: '待後台確認',
          approved: '已確認預約',
          rejected: '未獲確認',
          cancelled: '已取消',
          expired: '暫占已到期',
        } as Record<string, string>
      )[s] || s
    );
  }
  private headers() {
    return this.liffMode ? this.line.headers() : {};
  }
  private async read<T>(path: string): Promise<T> {
    return firstValueFrom(
      this.http.get<T>(this.base + path, { headers: this.headers() }).pipe(timeout(15000)),
    );
  }
  private async refresh() {
    const list = await this.read<any>('');
    const orders = await this.read<any>('/orders');
    if (!Array.isArray(list?.items) || !Array.isArray(orders?.items))
      throw Error('預約資料未確認，請重新載入。');
    let treatments:any[]=[];
    if(this.treatmentsMode){
      const data=await firstValueFrom(this.http.get<any>(environment.apiUrl+'/commerce/orders').pipe(timeout(15000)));
      if(!Array.isArray(data?.items))throw Error('療程資料未確認，請重新載入。');
      treatments=data.items.filter((o:any)=>o.kind==='service'&&o.payment_status==='已付款'&&o.order_status!=='已取消'&&(!o.refund_state||o.refund_state==='none'));
    }
    const available = orders.items.filter(
      (o: any) =>
        !list.items.some((r: any) => String(r.order_id) === String(o.id) && r.status === 'pending'),
    );
    this.requests.set(list.items);
    this.changeHours.set(Number.isInteger(list.memberChangeHours) ? list.memberChangeHours : 0);
    this.orders.set(available);
    this.treatments.set(treatments);
    if(this.treatmentsMode&&!this.treatmentTabInitialized){
      this.treatmentTab.set(this.treatmentTabs.find(t=>t.id!=='all'&&treatments.some(o=>this.treatmentState(o)===t.id))?.id||'all');
      this.treatmentTabInitialized=true;
    }
    this.dataLoaded.set(true);
    this.slots.set([]);
    this.slotId = '';
    this.orderId = '';
  }
  async load() {
    if (this.busy() || this.unknown()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const cap = await firstValueFrom(
        this.http.get<any>(this.base + '/capabilities').pipe(timeout(15000)),
      );
      this.capabilityLoaded.set(true);
      this.enabled.set(cap.enabled === true);
      this.liffEnabled.set(cap.liffEnabled === true);
      this.liffId = cap.liffId || '';
      this.lineBookingUrl.set(cap.liffEnabled === true && typeof cap.liffId === 'string' && /^\d{6,20}-[A-Za-z0-9]{4,20}$/.test(cap.liffId) ? 'https://liff.line.me/' + cap.liffId : '');
      if (this.enabled() && (!this.liffMode || this.lineReady())) {
        await this.refresh();
        this.refreshRequired.set(false);
      } else {
        this.requests.set([]);
        this.orders.set([]);
        this.slots.set([]);
        this.orderId = '';
        this.slotId = '';
      }
    } catch (e) {
      this.refreshRequired.set(true);
      this.feedback(e);
    } finally {
      this.busy.set(false);
    }
  }
  async connectLine() {
    if (this.busy() || this.unknown() || !this.liffEnabled()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      this.lineProgress.set('正在連線 LINE…');
      await this.line.connect(this.liffId);
      this.lineProgress.set('正在確認綁定與申請進度…');
      await this.refresh();
      this.lineReady.set(true);
      this.refreshRequired.set(false);
      this.lineReauthRequired.set(false);
    } catch (e) {
      this.lineReady.set(false);
      this.refreshRequired.set(true);
      this.feedback(e);
    } finally {
      this.lineProgress.set('');
      this.busy.set(false);
    }
  }
  reauthenticateLine() {
    if(this.busy() || this.unknown() || !this.lineReauthRequired()) return;
    try { this.line.reauthenticate(); } catch(e) { this.feedback(e); }
  }
  async chooseOrder() {
    if (this.busy() || this.unknown() || this.refreshRequired()) return;
    this.slots.set([]);
    this.slotId = '';
    if (!this.orderId) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const r = await this.read<any>('/orders/' + encodeURIComponent(this.orderId) + '/slots');
      this.slots.set(r.items);
    } catch (e) {
      this.feedback(e);
    } finally {
      this.busy.set(false);
    }
  }
  async mutate(path: string, body: unknown, historyOrderId = '') {
    if (this.busy() || this.unknown() || this.refreshRequired()) return;
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    let submitted = false,
      committed = false;
    try {
      const headers = this.headers();
      this.pendingKey = crypto.randomUUID();
      submitted = true;
      const result = await firstValueFrom(
        this.http
          .post<any>(this.base + path, body, {
            headers: { ...headers, 'Idempotency-Key': this.pendingKey },
          })
          .pipe(timeout(15000)),
      );
      committed = true;
      this.pendingKey = null;
      this.notice.set(
        result?.status === 'expired' ? '申請已到期，暫占已釋放。'
          : path.startsWith('/appointments/') ? '預約已取消，這堂療程可以再重新預約。'
          : (body as any)?.reschedule ? '已送出改期申請，服務人員確認前原預約仍為您保留。' : '操作已完成，請核對申請狀態。',
      );
      await this.refresh();
    } catch (e) {
      if (
        submitted &&
        !committed &&
        (!(e instanceof HttpErrorResponse) ||
          e.status === 0 ||
          e.status >= 500 ||
          e.error?.outcome === 'unknown')
      )
        this.unknown.set(true);
      this.feedback(e);
      if (committed) {
        this.refreshRequired.set(true);
        this.notice.set('操作已完成但重新載入失敗，請勿重送。');
      }
    } finally {
      this.busy.set(false);
      if(committed&&this.treatmentsMode&&!this.refreshRequired()){
        this.historyStatus.set(path===''?'pending':'all');
        this.navigateScreen('history',String((body as any)?.orderId||historyOrderId||this.historyOrderId()||''));
      }
    }
  }
  submit() {
    if (!this.orderId || !this.slotId) {
      this.error.set(!this.orderId ? '請選擇要預約的療程。' : '請選擇到訪時段。');
      // Take the member to the choice still missing.
      const el = this.doc.querySelector<HTMLElement>(!this.orderId ? '.course-option input' : '.slot-option input, .slot-options');
      if (el) focusField(el);
      return;
    }
    return this.mutate('', { orderId: this.orderId, slotId: this.slotId });
  }
  cancel(r: any) {
    return this.mutate('/' + r.id + '/cancel', { expectedVersion: r.version });
  }
  private feedback(e: any) {
    if(e?.code === 'LIFF_REAUTH_REQUIRED') {
      this.lineReady.set(false);
      this.lineReauthRequired.set(true);
      this.refreshRequired.set(true);
      this.error.set(e.message);
      return;
    }
    if (e?.status === 401 && e?.error?.code === 'LIFF_TOKEN_INVALID') {
      this.lineReady.set(false);
      this.lineReauthRequired.set(true);
      this.refreshRequired.set(true);
      this.error.set('LINE 身分未通過驗證，官網會員登入仍保留。請按「重新登入 LINE」更新 LINE 身分後再驗證。');
      return;
    }
    this.error.set(e?.error?.message || e?.message || '操作失敗，請停止並確認狀態。');
  }
}
