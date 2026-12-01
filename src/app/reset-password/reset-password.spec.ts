import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ResetPasswordComponent } from './reset-password';

describe('ResetPasswordComponent', () => {
  let component: ResetPasswordComponent;
  let fixture: ComponentFixture<ResetPasswordComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      imports: [ResetPasswordComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(ResetPasswordComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
  it('rejects overlong UTF-8 input without HTTP',()=>{
    component.token='a'.repeat(64);component.newPassword=component.confirmPassword='密'.repeat(25);component.resetPassword();
    expect(component.errorMessage).toContain('72');TestBed.inject(HttpTestingController).expectNone(r=>r.url.endsWith('/reset-password'));
  });
  it('blocks duplicate requests and freezes inconclusive responses',()=>{
    component.token='a'.repeat(64);component.newPassword=component.confirmPassword='synthetic-password';component.resetPassword();component.resetPassword();
    const h=TestBed.inject(HttpTestingController);h.expectOne(r=>r.url.endsWith('/reset-password')).flush({});
    expect(component.unknown).toBe(true);expect(component.newPassword).toBe('');component.resetPassword();h.expectNone(r=>r.url.endsWith('/reset-password'));h.verify();
  });
});
