import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AdminArticleAddComponent } from './admin-article-add/admin-article-add';
import { AdminArticleEditComponent } from './admin-article-edit/admin-article-edit';
import { ArticleService } from '../../services/admin-article';

describe.each(['add', 'edit'] as const)('article %s image selection', kind => {
  const create = vi.fn();
  const revoke = vi.fn();
  beforeEach(() => {
    create.mockReset().mockReturnValueOnce('blob:first').mockReturnValue('blob:second');
    revoke.mockReset();
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL = create;
      static override revokeObjectURL = revoke;
    });
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: ArticleService, useValue: {} }],
    });
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });
  function setup() {
    const fixture = kind === 'add'
      ? TestBed.createComponent(AdminArticleAddComponent)
      : TestBed.createComponent(AdminArticleEditComponent);
    const component = fixture.componentInstance;
    const select = (file?: File) => {
      const input = { files: file ? [file] : [], value: 'chosen' };
      const event = { target: input } as unknown as Event;
      if (component instanceof AdminArticleAddComponent) component.onFileSelected(event);
      else component.onImageSelected(event);
      return input;
    };
    return { fixture, component, select };
  }
  it('preserves the last accepted image after rejection or picker cancellation', () => {
    const { component, select } = setup();
    select(new File(['valid'], 'image.png', { type: 'image/png' }));
    expect(select(new File(['svg'], 'image.svg', { type: 'image/svg+xml' })).value).toBe('');
    expect(component.imageError()).toBeTruthy();
    expect(component.imagePreview).toBe('blob:first');
    select();
    expect(component.imagePreview).toBe('blob:first');
    select(new File([], 'empty.png', { type: 'image/png' }));
    expect(create).toHaveBeenCalledTimes(1);
    expect(revoke).not.toHaveBeenCalled();
  });
  it('releases replaced and destroyed previews and ignores selection during saving', () => {
    const { fixture, component, select } = setup();
    const file = new File(['valid'], 'image.webp', { type: 'image/webp' });
    select(file);
    component.submitting.set(true);
    select(file);
    expect(create).toHaveBeenCalledTimes(1);
    component.submitting.set(false);
    select(file);
    expect(revoke).toHaveBeenCalledWith('blob:first');
    expect(component.imageError()).toBe('');
    fixture.destroy();
    expect(revoke).toHaveBeenLastCalledWith('blob:second');
    expect(revoke).toHaveBeenCalledTimes(2);
  });
});
