import { createRoot } from 'react-dom/client';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { KomaRoot } from '~/components/KomaRoot';
import { POPUP_ENABLED_KEY } from '~/stores/popup-store';
import '~/styles/globals.css';

/** Window-level guard: one content-script UI per page, even across re-injection. */
const INJECTED = '__komaContentScriptInjected';

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  cssInjectionMode: 'ui',

  async main(ctx) {
    const scope = window as unknown as Record<string, unknown>;
    if (scope[INJECTED]) return;
    scope[INJECTED] = true;

    const ui = await createShadowRootUi(ctx, {
      name: 'koma-ui',
      position: 'inline',
      // Attach to <html>, never to <body>/<main>: site app roots (#root,
      // #__next, #app) replace their own subtree and often create stacking
      // contexts. A direct child of <html> is outside all of them.
      anchor: () => document.documentElement,
      isolateEvents: true,
      // Later :host rule in the same shadow stylesheet: beats WXT's
      // `:host{all:initial !important}` reset (inline styles cannot).
      // The host is fixed, zero-size and click-through; only Koma's own fixed
      // children (launcher/panel/overlay) take events.
      css: ':host{position:fixed!important;top:0!important;left:0!important;width:0!important;height:0!important;z-index:2147483647!important;pointer-events:none!important;}',
      onMount: (container, _shadow, shadowHost) => {
        // !important is required: WXT injects `:host{all:initial !important}`,
        // which would otherwise override these declarations.
        const important = (prop: string, value: string) => shadowHost.style.setProperty(prop, value, 'important');
        important('position', 'fixed');
        important('top', '0');
        important('left', '0');
        important('width', '0');
        important('height', '0');
        important('z-index', '2147483647');
        important('pointer-events', 'none');
        const root = createRoot(container);
        root.render(<KomaRoot />);
        return root;
      },
      onRemove: (root) => root?.unmount(),
    });

    let mounted = false;
    let hostObserver: MutationObserver | null = null;

    /**
     * Watch only direct <html>/<document> children. That is enough to notice
     * our host being removed, while ignoring the constant churn inside site
     * app roots. If the host is removed (aggressive DOM replacement), put the
     * same live Shadow DOM host back — the React tree is untouched.
     */
    const watchHost = () => {
      if (hostObserver) return;
      hostObserver = new MutationObserver(() => {
        if (!mounted || ui.shadowHost.isConnected) return;
        document.documentElement.append(ui.shadowHost);
      });
      hostObserver.observe(document.documentElement, { childList: true });
      hostObserver.observe(document, { childList: true });
    };

    const attach = () => {
      if (mounted) return;
      ui.mount();
      mounted = true;
      watchHost();
    };

    const detach = () => {
      if (!mounted) return;
      mounted = false;
      hostObserver?.disconnect();
      hostObserver = null;
      ui.remove();
    };

    const sync = (enabled: boolean) => {
      if (enabled) attach();
      else detach();
    };

    // chrome.storage.onChanged fires in every open tab, so a toolbar-popup
    // toggle applies immediately without reloading the page.
    let receivedChange = false;
    const onStorageChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local') return;
      const change = changes[POPUP_ENABLED_KEY];
      if (!change) return;
      receivedChange = true;
      sync(change.newValue !== false);
    };
    chrome.storage.onChanged.addListener(onStorageChange);

    ctx.onInvalidated(() => {
      chrome.storage.onChanged.removeListener(onStorageChange);
      hostObserver?.disconnect();
      hostObserver = null;
      scope[INJECTED] = false;
    });

    // Initial state. Default ON, matching DEFAULT_POPUP_ENABLED.
    let enabled = true;
    try {
      const stored = await chrome.storage.local.get(POPUP_ENABLED_KEY);
      enabled = stored?.[POPUP_ENABLED_KEY] !== false;
    } catch { /* storage unavailable: keep default */ }
    // A storage event that landed while reading wins over the (stale) read.
    if (!receivedChange) sync(enabled);
  },
});
