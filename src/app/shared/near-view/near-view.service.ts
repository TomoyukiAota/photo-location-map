import { Service } from '@angular/core';

/**
 * How near the part of the page that is shown an element counts as near, in pixels: as near as Chromium starts to load
 * an image whose loading is lazy, which it did from about 1250 pixels away in the sidebar
 * (docs/tasks/20261119_lazy-tree-rows/STATUS.md), so that the thumbnail of a row of the tree starts to load when it did
 * while every row made its thumbnail at once.
 */
export const nearViewMarginPx = 1250;

/**
 * How far the middle of an entry's element is from the middle of the window, in pixels, as the observer measured it:
 * the middle of its root's bounds, which its margin widens on each side alike. 0 where it gives no bounds.
 */
function distanceFromMiddle({ boundingClientRect: element, rootBounds: window }: IntersectionObserverEntry): number {
  if (!element || !window)
    return 0;
  return Math.abs((element.top + element.bottom) / 2 - (window.top + window.bottom) / 2);
}

/**
 * Tells when an element comes near the part of the page that is shown.
 * TL;DR: One IntersectionObserver for every element, with a margin around the window and around each box that the
 * element scrolls in, such as the sidebar's pane; it stops watching an element once the element has come near.
 * Details: The margin around the window is the observer's rootMargin, and the one around the boxes is its
 * scrollMargin. A row of the folder tree scrolls in the sidebar's pane, which fills the window's height and hides
 * what is below its own view: with rootMargin alone, a row just below the pane's view would not count as near.
 */
@Service()
export class NearViewService {
  /** What to do when each element that is watched comes near. */
  private readonly whenNear = new Map<Element, (distanceFromMiddle: number) => void>();
  private readonly onVisibility = new Map<Element, (isNear: boolean) => void>();
  private observer: IntersectionObserver | undefined;

  /**
   * Calls `whenNear` once, when the element comes near the part of the page that is shown, or, when it is near
   * already, as soon as the page has been laid out, with how far the element's middle is from the window's then, in
   * pixels. Returns a function that stops watching the element, for an element that is removed before it came near.
   */
  public watch(element: Element, whenNear: (distanceFromMiddle: number) => void): () => void {
    this.whenNear.set(element, whenNear);
    this.observe(element);
    return () => {
      if (this.whenNear.delete(element))
        this.unobserveIfUnused(element);
    };
  }

  /** Tells when an element enters or leaves the same margin, including when a popup's content is detached. */
  public watchVisibility(element: Element, onVisibility: (isNear: boolean) => void): () => void {
    this.onVisibility.set(element, onVisibility);
    this.observe(element);
    return () => {
      if (this.onVisibility.delete(element))
        this.unobserveIfUnused(element);
    };
  }

  private observe(element: Element): void {
    this.observer ??= new IntersectionObserver(entries => this.handle(entries), {
      rootMargin: `${nearViewMarginPx}px`,
      scrollMargin: `${nearViewMarginPx}px`,
    });
    this.observer.observe(element);
  }

  private handle(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      const whenNear = this.whenNear.get(entry.target);
      if (entry.isIntersecting && whenNear) {
        this.whenNear.delete(entry.target);
        this.unobserveIfUnused(entry.target);
        whenNear(distanceFromMiddle(entry));
      }
      this.onVisibility.get(entry.target)?.(entry.isIntersecting);
    }
  }

  private unobserveIfUnused(element: Element): void {
    if (!this.whenNear.has(element) && !this.onVisibility.has(element))
      this.observer?.unobserve(element);
  }
}
