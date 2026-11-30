import { TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { AdminHomeBanners } from './home-banners';
import { HomeBannerService, DEFAULT_HOME_BANNERS } from '../../services/home-banners';
describe('homepage banner administration', () => {
  function setup() {
    const saveResult = new Subject<any>();
    const reorderResult = new Subject<any>();
    let reorders = 0;
    let saves = 0;
    const api = {
      list: () => of({ items: DEFAULT_HOME_BANNERS }),
      imageUrl: (x: string) => x,
      save: () => {
        saves++;
        return saveResult;
      },
      remove: () => of({}),
      reorder: () => {
        reorders++;
        return reorderResult;
      },
    };
    TestBed.configureTestingModule({
      imports: [AdminHomeBanners],
      providers: [{ provide: HomeBannerService, useValue: api }],
    });
    const fixture = TestBed.createComponent(AdminHomeBanners);
    fixture.detectChanges();
    return {
      fixture,
      component: fixture.componentInstance,
      api,
      saveResult,
      reorderResult,
      saves: () => saves,
      reorders: () => reorders,
    };
  }
  it('does not allow closing or duplicate submission while saving', () => {
    const t = setup();
    t.component.open(DEFAULT_HOME_BANNERS[0]);
    t.component.save();
    t.component.save();
    t.component.close();
    expect(t.saves()).toBe(1);
    expect(t.component.editor()).toBe(true);
    t.saveResult.next({});
    t.saveResult.complete();
    expect(t.component.editor()).toBe(false);
    expect(t.component.saving()).toBe(false);
  });
  it('unknown commit blocks resubmission and requires manual result inspection', () => {
    const t = setup();
    t.component.open(DEFAULT_HOME_BANNERS[0]);
    t.component.save();
    t.saveResult.error({ status: 503, error: { code: 'COMMIT_UNKNOWN' } });
    t.component.save();
    expect(t.saves()).toBe(1);
    expect(t.component.uncertain()).toBe(true);
    expect(t.component.formError()).toContain('不要重複提交');
    t.component.close();
    expect(t.component.editor()).toBe(false);
    t.component.open(DEFAULT_HOME_BANNERS[0]);
    expect(t.component.editor()).toBe(false);
    expect(t.component.needsReload()).toBe(true);
    t.api.list = () => throwError(() => ({ status: 503 }));
    t.component.load();
    t.component.open(DEFAULT_HOME_BANNERS[0]);
    expect(t.component.editor()).toBe(false);
    t.api.list = () => of({ items: DEFAULT_HOME_BANNERS });
    t.component.load();
    t.component.open(DEFAULT_HOME_BANNERS[0]);
    expect(t.component.editor()).toBe(true);
  });
  it('blocks save during image decoding and restores the original preview after failure', () => {
    const t = setup();
    t.component.open(DEFAULT_HOME_BANNERS[0]);
    let reader!: FileReader;
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function(this: FileReader) { reader = this; });
    try {
      t.component.selectImage({ target: { files: [new File(['valid'], 'image.png', { type: 'image/png' })] } } as unknown as Event);
      expect(t.component.imageLoading()).toBe(true);
      t.component.save();
      expect(t.saves()).toBe(0);
      reader.dispatchEvent(new ProgressEvent('error'));
      expect(t.component.imageLoading()).toBe(false);
      expect(t.component.image).toBeNull();
      expect(t.component.preview()).toBe(DEFAULT_HOME_BANNERS[0].image);
      expect(t.component.formError()).toContain('圖片讀取失敗');
    } finally { read.mockRestore(); }
  });
  it('rejects empty images without replacing a valid original preview', () => {
    const t = setup();
    t.component.open(DEFAULT_HOME_BANNERS[0]);
    const input = { files: [new File([], 'empty.png', { type: 'image/png' })], value: 'chosen' };
    t.component.selectImage({ target: input } as unknown as Event);
    expect(input.value).toBe('');
    expect(t.component.preview()).toBe(DEFAULT_HOME_BANNERS[0].image);
    expect(t.component.image).toBeNull();
    expect(t.component.imageLoading()).toBe(false);
  });
  it('missing schema is an explicit error, not an empty list', () => {
    const t = setup();
    t.api.list = () =>
      throwError(() => ({
        status: 503,
        error: { code: 'BANNER_SCHEMA_NOT_READY', message: '尚未設定資料表' },
      }));
    t.component.load();
    t.fixture.detectChanges();
    expect(t.component.error()).toBe('尚未設定資料表');
    expect(t.fixture.nativeElement.textContent).toContain('無法顯示輪播圖片');
    expect(t.fixture.nativeElement.textContent).not.toContain('尚未新增輪播圖片');
  });
  it('keyboard reorder is one batch and blocks additional writes until acknowledged', () => {
    const t = setup();
    t.component.sortKey(
      new KeyboardEvent('keydown', { key: 'ArrowDown' }),
      DEFAULT_HOME_BANNERS[0],
    );
    expect(t.reorders()).toBe(1);
    expect(t.component.rows()[1].id).toBe('1');
    t.component.sortKey(
      new KeyboardEvent('keydown', { key: 'ArrowDown' }),
      DEFAULT_HOME_BANNERS[0],
    );
    t.component.open();
    expect(t.reorders()).toBe(1);
    expect(t.component.editor()).toBe(false);
    const items = t.component
      .rows()
      .map((r, i) => ({ id: r.id, sortOrder: (i + 1) * 10, version: r.version + 1 }));
    t.reorderResult.next({ items });
    t.reorderResult.complete();
    expect(t.component.rows()[0].version).toBe(2);
    expect(t.component.sorting()).toBe(false);
  });
  it('unknown reorder restores the visible baseline and blocks resubmission until a fresh read', () => {
    const t = setup();
    t.component.sortKey(new KeyboardEvent('keydown', { key: 'End' }), DEFAULT_HOME_BANNERS[0]);
    t.reorderResult.error({ status: 503, error: { code: 'COMMIT_UNKNOWN' } });
    expect(t.component.rows()[0].id).toBe('1');
    expect(t.component.needsReload()).toBe(true);
    expect(t.component.sortError()).toContain('不會自動重送');
    t.component.sortKey(
      new KeyboardEvent('keydown', { key: 'ArrowDown' }),
      DEFAULT_HOME_BANNERS[0],
    );
    expect(t.reorders()).toBe(1);
    t.component.load();
    expect(t.component.needsReload()).toBe(false);
  });
  it('no-op moves at list boundaries do not write', () => {
    const t = setup();
    t.component.sortKey(new KeyboardEvent('keydown', { key: 'ArrowUp' }), DEFAULT_HOME_BANNERS[0]);
    expect(t.reorders()).toBe(0);
    t.component.sortKey(new KeyboardEvent('keydown', { key: 'Home' }), DEFAULT_HOME_BANNERS[0]);
    expect(t.reorders()).toBe(0);
  });
});
