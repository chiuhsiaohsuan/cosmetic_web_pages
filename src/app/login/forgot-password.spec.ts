import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting,HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ForgotPassword } from './forgot-password';
describe('Forgot password offline HTTP',()=>{
  beforeEach(()=>TestBed.configureTestingModule({imports:[ForgotPassword],providers:[provideHttpClient(),provideHttpClientTesting(),provideRouter([])]}));
  afterEach(()=>TestBed.inject(HttpTestingController).verify());
  it('blocks duplicate submissions and does not claim delivery after acceptance',()=>{
    const c=TestBed.createComponent(ForgotPassword).componentInstance,h=TestBed.inject(HttpTestingController);
    c.email='synthetic@example.invalid';c.sendResetEmail();c.sendResetEmail();
    h.expectOne(r=>r.url.endsWith('/forgot-password')).flush({accepted:true});
    expect(c.accepted).toBe(true);expect(c.message).toContain('不代表郵件已送達');c.sendResetEmail();h.expectNone(r=>r.url.endsWith('/forgot-password'));
  });
  it('stops on an unknown result instead of retrying',()=>{
    const c=TestBed.createComponent(ForgotPassword).componentInstance,h=TestBed.inject(HttpTestingController);
    c.email='synthetic@example.invalid';c.sendResetEmail();h.expectOne(r=>r.url.endsWith('/forgot-password')).flush({}, {status:503,statusText:'Unavailable'});
    expect(c.unknown).toBe(true);c.sendResetEmail();h.expectNone(r=>r.url.endsWith('/forgot-password'));
  });
  it('leaves 處理中… once the request is accepted', async ()=>{
    const fx=TestBed.createComponent(ForgotPassword),h=TestBed.inject(HttpTestingController);await fx.whenStable();
    fx.componentInstance.email='synthetic@example.invalid';fx.nativeElement.querySelector('form').dispatchEvent(new Event('submit'));fx.detectChanges();
    const button=()=>fx.nativeElement.querySelector('button[type=submit]').textContent.trim();
    expect(button()).toBe('處理中…');
    h.expectOne(r=>r.url.endsWith('/forgot-password')).flush({accepted:true});await fx.whenStable();
    expect(button()).toBe('申請重設密碼');expect(fx.nativeElement.querySelector('[role=status]').textContent).toContain('申請已受理');
  });
});
