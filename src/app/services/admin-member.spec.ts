import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';

import { AdminMemberService } from './admin-member';

describe('AdminMemberService', () => {
  let service: AdminMemberService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],});
    service = TestBed.inject(AdminMemberService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
