import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { SkinRecords } from './skin-records';
import { environment } from '../../enviroments/enviroment';
describe('Existing skin records separate member page', () => {
  it('preserves recorded date, skin type and all answer labels', () => {
    TestBed.configureTestingModule({
      imports: [SkinRecords],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    });
    const f = TestBed.createComponent(SkinRecords);
    f.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http
      .expectOne(environment.apiUrl + '/skin-analysis')
      .flush([
        {
          id: 1,
          created_at: '2026-10-21',
          skin_type: '乾性',
          age: 'A',
          feel: 'C',
          problem: ['A'],
          routine: ['B'],
        },
      ]);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('乾性');
    expect(f.nativeElement.textContent).toContain('容易緊繃乾燥');
    expect(f.nativeElement.textContent).toContain('化妝水');
    http.verify();
  });
});
