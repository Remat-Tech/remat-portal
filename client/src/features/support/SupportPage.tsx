import { Icon } from '../../Icon';

/**
 * Where the portal's Support card lands while support is being built.
 *
 * Reached only under `npm run web` (see `SUPPORT_OPEN` in App.tsx); a build draws no card and
 * sends `#/support` back to the portal. My requests, the queues and the request page replace
 * this page (Support TDD 16, stage 1).
 */
export function SupportPage() {
  return (
    <div className="portal">
      <main className="portal-page">
        <header className="directory-head">
          <a className="back" href="#/" aria-label="Back to Remat Portal">
            <Icon name="back" />
          </a>

          <h1>Support</h1>
        </header>

        <p>Support is being built. Your requests will open here.</p>
      </main>
    </div>
  );
}
