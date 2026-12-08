import { DOCUMENT } from '@angular/common';
import { DestroyRef, inject } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';

/** The public site (canonical and share links always point here, whatever host serves the page). */
export const SITE_URL = 'https://chengyi-group.com.tw';
/** Shared when a page has no picture of its own. */
export const DEFAULT_SHARE_IMAGE = SITE_URL + '/logo.png';

export interface PageMeta { title: string; description: string; path: string; image?: string; }

const TAGS: [attr: 'name' | 'property', key: string][] = [
  ['name', 'description'], ['property', 'og:title'], ['property', 'og:description'], ['property', 'og:url'], ['property', 'og:type'],
  ['property', 'og:site_name'], ['property', 'og:image'], ['name', 'twitter:card'],
];

/**
 * Title, description, canonical link and share tags (og:*) for one page. Call it in a component's injection context; when
 * the page closes, the values it replaced come back, so the next page (which may set none) does not keep this page's title.
 * Search engines read these after the page runs; share previews (LINE, Facebook) read only the served HTML.
 */
export function pageMeta() {
  const title = inject(Title), meta = inject(Meta), doc = inject(DOCUMENT);
  const saved = {
    title: title.getTitle(),
    tags: TAGS.map(([attr, key]) => [attr, key, meta.getTag(`${attr}="${key}"`)?.content ?? null] as const),
    canonical: doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.getAttribute('href') ?? null,
  };
  const canonical = (href: string | null) => {
    let link = doc.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!href) { link?.remove(); return; }
    if (!link) { link = doc.createElement('link'); link.setAttribute('rel', 'canonical'); doc.head.appendChild(link); }
    link.setAttribute('href', href);
  };
  inject(DestroyRef).onDestroy(() => {
    title.setTitle(saved.title);
    for (const [attr, key, content] of saved.tags) {
      if (content === null) meta.removeTag(`${attr}="${key}"`);
      else meta.updateTag({ [attr]: key, content });
    }
    canonical(saved.canonical);
  });
  return (p: PageMeta) => {
    const url = SITE_URL + p.path, image = p.image ? (p.image.startsWith('http') ? p.image : SITE_URL + p.image) : DEFAULT_SHARE_IMAGE;
    const full = `${p.title}｜承檍`;
    title.setTitle(full);
    const values: Record<string, string> = {
      description: p.description, 'og:title': full, 'og:description': p.description, 'og:url': url, 'og:type': 'website',
      'og:site_name': '承檍', 'og:image': image, 'twitter:card': 'summary_large_image',
    };
    for (const [attr, key] of TAGS) meta.updateTag({ [attr]: key, content: values[key] });
    canonical(url);
  };
}
