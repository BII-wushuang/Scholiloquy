import { beforeEach, expect, it, vi } from 'vitest';
import type { FoliateView } from '@/types/view';
import type { ViewSettings } from '@/types/book';
const state = vi.hoisted(() => ({ settings: { scrolled: false, disableClick: false, continuousScroll: true }, toggle: vi.fn() }));
vi.mock('react', () => ({ useEffect: vi.fn() }));
vi.mock('../../context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('../../store/readerStore', () => ({ useReaderStore: () => ({ getViewSettings: () => state.settings, getViewState: () => ({ inited: true }), hoveredBookKey: null, setHoveredBookKey: state.toggle }) }));
vi.mock('../../store/bookDataStore', () => ({ useBookDataStore: () => ({ getBookData: () => ({ isFixedLayout: false }) }) }));
vi.mock('../../store/deviceStore', () => ({ useDeviceControlStore: () => ({}) }));
vi.mock('../../utils/event', () => ({ eventDispatcher: { dispatchSync: () => false } }));
vi.mock('../../services/environment', () => ({ isTauriAppPlatform: () => false }));
vi.mock('../../utils/window', () => ({ tauriGetWindowLogicalPosition: vi.fn() }));
import { usePagination, viewPagination } from '../../app/reader/hooks/usePagination';
function reader() {
  const view = { book: {}, renderer: { scrolled: state.settings.scrolled, nextSection: vi.fn() }, prev: vi.fn(), next: vi.fn() };
  const element = document.createElement('div');
  element.getBoundingClientRect = () => ({ left: 0, width: 1000 }) as DOMRect;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- React effects are mocked for this isolated navigation unit test.
  return { view, ...usePagination('book', { current: view as unknown as FoliateView }, { current: element }) };
}
const tap = (screenX: number) => new MessageEvent('message', { data: { bookKey: 'book', type: 'iframe-single-click', screenX } });
beforeEach(() => { vi.clearAllMocks(); state.settings.scrolled = false; });
it.each([50, 950])('does not paginate on a scrolling-mode tap at %s with old click settings', async x => {
  state.settings.scrolled = true; const r = reader(); await r.handlePageFlip(tap(x));
  expect(r.view.next).not.toHaveBeenCalled(); expect(r.view.prev).not.toHaveBeenCalled();
  expect(state.toggle).toHaveBeenCalledWith('book');
});
it('does not paginate on outside-margin taps in scrolling mode', async () => {
  state.settings.scrolled = true; const r = reader();
  await r.handlePageFlip({ type: 'click', clientX: 950 } as never);
  expect(r.view.next).not.toHaveBeenCalled(); expect(r.view.prev).not.toHaveBeenCalled();
});
it('allows page-turn taps to cross chapters and wheel navigation to cross chapters', async () => {
  const r = reader(); await r.handlePageFlip(tap(950));
  expect(r.view.next).toHaveBeenLastCalledWith(undefined, true);
  await r.handlePageFlip(new MessageEvent('message', { data: { bookKey: 'book', type: 'iframe-wheel', deltaY: -1 } }));
  expect(r.view.prev).toHaveBeenLastCalledWith(undefined, true);
});
it('preserves explicit page and chapter navigation', () => {
  const r = reader(); const view = r.view as unknown as FoliateView;
  viewPagination(view, state.settings as ViewSettings, 'right');
  expect(r.view.next).toHaveBeenCalledWith(undefined, true);
  viewPagination(view, state.settings as ViewSettings, 'right', 'section');
  expect(r.view.renderer.nextSection).toHaveBeenCalledOnce();
});

it('allows a previous-page tap to return to the previous chapter', async () => {
  const r = reader(); await r.handlePageFlip(tap(50));
  expect(r.view.prev).toHaveBeenCalledWith(undefined, true);
});
