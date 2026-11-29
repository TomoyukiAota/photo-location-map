import { TestBed } from '@angular/core/testing';
import { NearViewService } from './near-view.service';

/** An IntersectionObserver, which jsdom has none of: the test reports which elements intersect. */
class ObserverDouble {
  public static readonly made: ObserverDouble[] = [];
  public readonly observed = new Set<Element>();

  constructor(private readonly callback: IntersectionObserverCallback, public readonly options: IntersectionObserverInit) {
    ObserverDouble.made.push(this);
  }

  public observe(element: Element): void {
    this.observed.add(element);
  }

  public unobserve(element: Element): void {
    this.observed.delete(element);
  }

  public disconnect(): void {
    this.observed.clear();
  }

  /**
   * Reports each element as near or not, as the page does after a layout that changed it, with where it is and where
   * the window is when they are given.
   */
  public report(...changes: [Element, boolean, Partial<IntersectionObserverEntry>?][]): void {
    const entries = changes.map(([target, isIntersecting, geometry]) => ({ target, isIntersecting, ...geometry }) as IntersectionObserverEntry);
    this.callback(entries, this as unknown as IntersectionObserver);
  }
}

describe('NearViewService', () => {
  let service: NearViewService;

  beforeEach(() => {
    ObserverDouble.made.length = 0;
    vi.stubGlobal('IntersectionObserver', ObserverDouble);
    service = TestBed.inject(NearViewService);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('watches every element with one observer, with the same margin around the window and around the boxes that scroll', () => {
    service.watch(document.createElement('div'), () => undefined);
    service.watch(document.createElement('div'), () => undefined);

    expect(ObserverDouble.made).toHaveLength(1);
    expect(ObserverDouble.made[0].options).toEqual({ rootMargin: '1250px', scrollMargin: '1250px' });
    expect(ObserverDouble.made[0].observed.size).toBe(2);
  });

  it('tells once that an element has come near, and stops watching it then', () => {
    const [near, far] = [document.createElement('div'), document.createElement('div')];
    const told: string[] = [];
    service.watch(near, () => told.push('near'));
    service.watch(far, () => told.push('far'));
    const observer = ObserverDouble.made[0];

    observer.report([near, true], [far, false]);

    expect(told).toEqual(['near']);
    expect([...observer.observed]).toEqual([far]);
    // A report that the observer had made before it stopped watching the element.
    observer.report([near, true]);
    expect(told).toEqual(['near']);
  });

  it('tells how far the middle of an element that has come near is from the middle of the window', () => {
    const [above, inView, unknown] = [document.createElement('div'), document.createElement('div'), document.createElement('div')];
    const told: [string, number][] = [];
    service.watch(above, distance => told.push(['above', distance]));
    service.watch(inView, distance => told.push(['in view', distance]));
    service.watch(unknown, distance => told.push(['unknown', distance]));
    // A window of 800 pixels, whose bounds the observer's margin widens to -1250 and 2050.
    const rootBounds = { top: -1250, bottom: 2050 } as DOMRectReadOnly;

    ObserverDouble.made[0].report(
      [above, true, { boundingClientRect: { top: -700, bottom: -400 } as DOMRectReadOnly, rootBounds }],
      [inView, true, { boundingClientRect: { top: 300, bottom: 600 } as DOMRectReadOnly, rootBounds }],
      [unknown, true]);

    expect(told).toEqual([['above', 950], ['in view', 50], ['unknown', 0]]);
  });

  it('stops watching an element that goes before it has come near', () => {
    const element = document.createElement('div');
    const whenNear = vi.fn();
    const stopWatching = service.watch(element, whenNear);
    const observer = ObserverDouble.made[0];

    stopWatching();
    observer.report([element, true]);

    expect(observer.observed.size).toBe(0);
    expect(whenNear).not.toHaveBeenCalled();
  });

  it('keeps reporting entry and exit while an element also has a one-time near watcher', () => {
    const element = document.createElement('div');
    const whenNear = vi.fn();
    const onVisibility = vi.fn();
    service.watch(element, whenNear);
    const stop = service.watchVisibility(element, onVisibility);
    const observer = ObserverDouble.made[0];

    observer.report([element, true]);
    expect(observer.observed.has(element)).toBe(true);
    observer.report([element, false], [element, true]);
    stop();
    observer.report([element, false]);

    expect(whenNear).toHaveBeenCalledTimes(1);
    expect(onVisibility.mock.calls).toEqual([[true], [false], [true]]);
    expect(observer.observed.has(element)).toBe(false);
  });
});
