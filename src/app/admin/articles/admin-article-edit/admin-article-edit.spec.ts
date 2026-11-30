import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { AdminArticleEditComponent } from './admin-article-edit';

describe('AdminArticleEditComponent', () => {
  let component: AdminArticleEditComponent;
  let fixture: ComponentFixture<AdminArticleEditComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      imports: [AdminArticleEditComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(AdminArticleEditComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
