import {TestBed} from '@angular/core/testing';
import { dialogs } from '../shared/dialog';
import {provideHttpClient} from '@angular/common/http';
import {provideHttpClientTesting,HttpTestingController} from '@angular/common/http/testing';
import {LineBinding} from './line-binding';
describe('LINE binding member controls',()=>{
  function setup(linked=false,available=false){
    TestBed.configureTestingModule({imports:[LineBinding],providers:[provideHttpClient(),provideHttpClientTesting()]});
    const fixture=TestBed.createComponent(LineBinding),http=TestBed.inject(HttpTestingController);
    fixture.detectChanges();http.expectOne(r=>r.url.endsWith('/line/status')).flush({available,linked,notifications_enabled:linked,consent_at:null,bound_at:null,blocked:false,sender_mode:'mock',friendship_confirmed_at:linked?'2026-10-21T10:00:00Z':null,current_friendship:'unknown'});fixture.detectChanges();return {fixture,http};
  }
  it('shows unavailable and mock disclosure without a fake bind action',()=>{
    const {fixture,http}=setup();expect(fixture.nativeElement.textContent).toContain('尚未開放');expect(fixture.nativeElement.textContent).toContain('不會發送真實');expect(fixture.nativeElement.querySelector('button')).toBeNull();http.verify();
  });
  it('labels synthetic fixture identity and offers explicit cleanup without automatic unlink',()=>{
    const {fixture,http}=setup(true,true);
    fixture.componentInstance.status.update(s=>({...s!,synthetic_fixture:true}));fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('尚未連接你的真實 LINE');
    expect(fixture.nativeElement.textContent).toContain('解除模擬綁定');
    expect(fixture.nativeElement.querySelector('input')).toBeNull();
    http.expectNone(r=>r.method==='DELETE');http.verify();
  });
  it('preserves legacy binding without instructing the member to unlink while new binding is unavailable',()=>{
    const {fixture,http}=setup(true,false);
    fixture.componentInstance.status.update(s=>({...s!,friendship_confirmed_at:null}));fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('既有綁定仍保留');
    expect(fixture.nativeElement.textContent).toContain('真實出貨通知尚不可用');
    expect(fixture.nativeElement.textContent).not.toContain('請解除後重新綁定');
    expect(fixture.componentInstance.status()?.linked).toBe(true);http.verify();
  });
  it('requires explicit consent and leaves binding false when start fails',()=>{
    const {fixture,http}=setup(false,true);const component=fixture.componentInstance;
    expect(fixture.nativeElement.querySelector('button').disabled).toBe(true);component.consent.set(true);component.bind();
    http.expectOne(r=>r.url.endsWith('/line/bind')).flush({message:'尚未開放'},{status:503,statusText:'Unavailable'});
    expect(component.status()?.linked).toBe(false);expect(component.busy()).toBe(false);expect(component.error()).toBe('尚未開放');http.verify();
  });
  it('shows success only when status confirms binding after ?line=linked',()=>{
    history.replaceState(null,'','/?line=linked');
    const {fixture,http}=setup(true,true);
    expect(fixture.nativeElement.textContent).toContain('LINE 綁定完成');expect(location.search).toBe('');http.verify();
  });
  it('does not claim success after ?line=linked when status is unlinked',()=>{
    history.replaceState(null,'','/?line=linked');
    const {fixture,http}=setup(false,true);
    expect(fixture.nativeElement.textContent).not.toContain('LINE 綁定完成');expect(fixture.componentInstance.error()).toContain('尚未完成');http.verify();
  });
  it('failed notification write restores checkbox and can retry',()=>{
    const {fixture,http}=setup(true,true);const component=fixture.componentInstance;const checkbox:HTMLInputElement=fixture.nativeElement.querySelector('input');
    expect(fixture.nativeElement.textContent).toContain('綁定成功不代表一定能收到通知');
    checkbox.checked=false;checkbox.dispatchEvent(new Event('change'));http.expectOne(r=>r.url.endsWith('/line/notifications')).flush({message:'failed'},{status:500,statusText:'Error'});
    expect(checkbox.checked).toBe(true);expect(component.status()?.notifications_enabled).toBe(true);expect(component.busy()).toBe(false);http.verify();
  });
  it('shows historical friendship separately from current friendship and preserves explicit consent',()=>{
    const {fixture,http}=setup(true,true);expect(fixture.nativeElement.textContent).toContain('這不是目前仍為好友的即時保證');
    expect(fixture.componentInstance.consent()).toBe(false);http.verify();
  });
  it('displays safe friendship callback failure without claiming a binding or starting another OAuth',()=>{
    history.replaceState(null,'','/?line=friendship_failed');const {fixture,http}=setup(false,true);
    expect(fixture.nativeElement.textContent).toContain('好友查核失敗');expect(fixture.componentInstance.status()?.linked).toBe(false);
    expect(location.search).toBe('');http.verify();
  });
  it('shows disabled notifications and unlinked state after explicit unlink without exposing identity',async()=>{
    const {fixture,http}=setup(true,true),component=fixture.componentInstance;vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    await component.unlink();const remove=http.expectOne(r=>r.url.endsWith('/line/binding'));
    expect(remove.request.method).toBe('DELETE');expect(remove.request.withCredentials).toBe(true);remove.flush({message:'已解除 LINE 綁定'});
    http.expectOne(r=>r.url.endsWith('/line/status')).flush({available:true,linked:false,notifications_enabled:false,sender_mode:'mock'});fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('已解除 LINE 綁定');expect(fixture.nativeElement.textContent).toContain('尚未綁定');
    vi.restoreAllMocks();http.verify();
  });
  it('requires a new binding to enable legacy notification settings without friendship evidence',()=>{
    const {fixture,http}=setup(true,true);fixture.componentInstance.status.update(s=>({...s!,notifications_enabled:false,friendship_confirmed_at:null}));fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('尚無好友查核紀錄');expect(fixture.nativeElement.textContent).toContain('通知已停用');
    expect(fixture.nativeElement.querySelector('input').disabled).toBe(true);http.verify();
  });
  it('handles invalid authorization URLs without browser navigation or storing credentials',()=>{
    const {fixture,http}=setup(false,true),component=fixture.componentInstance;component.consent.set(true);component.bind();
    const request=http.expectOne(r=>r.url.endsWith('/line/bind'));expect(request.request.body).toEqual({consent:true});expect(request.request.withCredentials).toBe(true);
    request.flush({authorization_url:'not a URL'});expect(component.busy()).toBe(false);expect(component.error()).toBe('綁定網址無效');http.verify();
  });
});
