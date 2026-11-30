import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { HttpInterceptorFn } from '@angular/common/http';

import { authInterceptor } from './auth-interceptor';
import { AuthService } from './services/auth';
import { environment } from '../enviroments/enviroment';

describe('authInterceptor', () => {
  const interceptor: HttpInterceptorFn = (req, next) =>
    TestBed.runInInjectionContext(() => authInterceptor(req, next));

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting(), provideRouter([]),{provide:AuthService,useValue:{clearLoginState:vi.fn()}}],});
  });

  it('should be created', () => {
    expect(interceptor).toBeTruthy();
  });
  it('keeps the website session when the LIFF booking API rejects only the LINE ID token', () => {
    const navigate = vi.fn().mockResolvedValue(true);
    TestBed.overrideProvider(Router, { useValue: { url: '/liff/booking', navigate } });
    const client=TestBed.inject(HttpClient),http=TestBed.inject(HttpTestingController),auth=TestBed.inject(AuthService);
    let failure:any;
    client.get(environment.apiUrl+'/commerce/booking-requests',{headers:{'X-Booking-Client':'liff','X-Line-Id-Token':'synthetic.payload.signature'}}).subscribe({error:e=>failure=e});
    const req=http.expectOne(environment.apiUrl+'/commerce/booking-requests');
    expect(req.request.withCredentials).toBe(true);
    req.flush({code:'LIFF_TOKEN_INVALID',message:'LINE 身分驗證失敗'},{status:401,statusText:'Unauthorized'});
    expect(auth.clearLoginState).not.toHaveBeenCalled();expect(navigate).not.toHaveBeenCalled();expect(failure.error.code).toBe('LIFF_TOKEN_INVALID');http.verify();
  });
  it.each([
    {path:'/commerce/booking-requests',code:'SESSION_INVALID',headers:{'X-Booking-Client':'liff'}},
    {path:'/commerce/booking-requests',code:'LIFF_TOKEN_INVALID',headers:{}},
    {path:'/orders/my',code:'LIFF_TOKEN_INVALID',headers:{'X-Booking-Client':'liff'}},
  ])('still clears a genuinely rejected or unscoped website session: $path $code',({path,code,headers})=>{
    const navigate=vi.fn().mockResolvedValue(true);TestBed.overrideProvider(Router,{useValue:{url:'/liff/booking',navigate}});
    const client=TestBed.inject(HttpClient),http=TestBed.inject(HttpTestingController),auth=TestBed.inject(AuthService);
    const requestHeaders:Record<string,string>={};
    if(headers['X-Booking-Client'])requestHeaders['X-Booking-Client']=headers['X-Booking-Client'];
    client.get(environment.apiUrl+path,{headers:requestHeaders}).subscribe({error:()=>{}});
    http.expectOne(environment.apiUrl+path).flush({code},{status:401,statusText:'Unauthorized'});
    expect(auth.clearLoginState).toHaveBeenCalledTimes(1);expect(navigate).toHaveBeenCalledWith(['/login'],{queryParams:{returnUrl:'/liff/booking'}});http.verify();
  });
  it.each(['/liff/booking', '/member/booking'])('401 on %s preserves the fixed booking return route', (returnUrl) => {
    const navigate = vi.fn().mockResolvedValue(true);
    TestBed.overrideProvider(Router, { useValue: { url: returnUrl, navigate } });
    const client = TestBed.inject(HttpClient), http = TestBed.inject(HttpTestingController);
    client.get(environment.apiUrl + '/commerce/booking-requests/capabilities').subscribe({ error: () => {} });
    http.expectOne(environment.apiUrl + '/commerce/booking-requests/capabilities').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(navigate).toHaveBeenCalledWith(['/login'], { queryParams: { returnUrl } });
    http.verify();
  });
  it('LINE API requests carry credentials; explicit consent POST receives CSRF header from the API',()=>{
    const client=TestBed.inject(HttpClient),http=TestBed.inject(HttpTestingController),base=environment.apiUrl;
    client.get(base+'/line/status').subscribe();
    const status=http.expectOne(base+'/line/status');expect(status.request.withCredentials).toBe(true);status.flush({linked:false});
    client.post(base+'/line/bind',{consent:true}).subscribe();
    const csrf=http.expectOne(base+'/csrf-token');expect(csrf.request.withCredentials).toBe(true);csrf.flush({token:'a'.repeat(64)});
    const bind=http.expectOne(base+'/line/bind');expect(bind.request.withCredentials).toBe(true);
    expect(bind.request.headers.get('X-CSRF-Token')).toBe('a'.repeat(64));expect(bind.request.body).toEqual({consent:true});
    expect(bind.request.headers.has('Authorization')).toBe(false);bind.flush({});http.verify();
  });
});
