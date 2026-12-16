import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const UNAUTHENTICATED = () =>
  jsonResponse(401, {
    error: {
      code: 'AUTHENTICATION_REQUIRED',
      message: 'You must be signed in to do that.',
      request_id: '',
      details: {},
    },
  });

const ME_OK = () =>
  jsonResponse(200, {
    data: {
      user: { id: 'user-1', name: 'Ada Owner', email: 'ada@example.com' },
      memberships: [{ business_id: 'biz-1', business_name: 'The Place', role: 'owner' }],
      csrf_token: 'test-csrf-token',
    },
  });

// A freshly seeded account: authenticated, but with no business yet -- this
// is the only case that should actually see onboarding step 1.
const ME_OK_NO_BUSINESS = () =>
  jsonResponse(200, {
    data: {
      user: { id: 'user-1', name: 'Ada Owner', email: 'ada@example.com' },
      memberships: [],
      csrf_token: 'test-csrf-token',
    },
  });

const HEALTH_READY = () => jsonResponse(200, { data: { status: 'ready', version: 'test' } });

/** Routes a stubbed fetch by URL path, like a tiny fake backend. */
function stubFetch(handlers: Record<string, () => Response | Promise<Response>>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url, 'http://localhost').pathname;
      const handler = handlers[path];
      if (!handler) {
        throw new Error(`unexpected fetch to ${path} in test`);
      }
      return Promise.resolve(handler());
    }),
  );
}

function renderApp(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});

describe('public routes', () => {
  it('renders the landing page at / without requiring auth', () => {
    stubFetch({ '/api/v1/me': UNAUTHENTICATED });
    renderApp('/');
    expect(screen.getByRole('heading', { level: 1, name: /run your bar/i })).toBeInTheDocument();
  });

  it('renders the login page at /login', () => {
    stubFetch({ '/api/v1/me': UNAUTHENTICATED });
    renderApp('/login');
    expect(screen.getByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
  });

  it('renders the signup page at /signup', () => {
    stubFetch({ '/api/v1/me': UNAUTHENTICATED });
    renderApp('/signup');
    expect(screen.getByRole('heading', { name: /set up your bar/i })).toBeInTheDocument();
  });

  it('renders a not-found route for unknown paths', () => {
    stubFetch({ '/api/v1/me': UNAUTHENTICATED });
    renderApp('/missing');
    expect(screen.getByRole('heading', { name: /page is not here/i })).toBeInTheDocument();
  });
});

describe('authenticated routes', () => {
  it('redirects /onboarding to /login when signed out', async () => {
    stubFetch({ '/api/v1/me': UNAUTHENTICATED });
    renderApp('/onboarding');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /welcome back/i })).toBeInTheDocument(),
    );
  });

  it('renders /onboarding step 1 for a signed-in user with no business yet', async () => {
    stubFetch({ '/api/v1/me': ME_OK_NO_BUSINESS });
    renderApp('/onboarding');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /create your business/i })).toBeInTheDocument(),
    );
  });

  it('redirects /onboarding to /dashboard for a user who already has a business', async () => {
    // Dashboard's greeting is time-of-day-based -- pin the clock so this
    // test's "good evening" expectation isn't at the mercy of when it runs.
    vi.setSystemTime(new Date('2026-01-01T19:00:00'));
    stubFetch({ '/api/v1/me': ME_OK, '/api/v1/health/ready': HEALTH_READY });
    renderApp('/onboarding');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /good evening/i })).toBeInTheDocument(),
    );
  });

  it('sends a signed-in user without a business from /signup to onboarding', async () => {
    stubFetch({ '/api/v1/me': ME_OK_NO_BUSINESS });
    renderApp('/signup');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /create your business/i })).toBeInTheDocument(),
    );
  });

  it('shows the signup form at /signup when signed out', async () => {
    stubFetch({ '/api/v1/me': UNAUTHENTICATED });
    renderApp('/signup');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /set up your bar/i })).toBeInTheDocument(),
    );
  });

  it('renders the install guide at /install once signed in', async () => {
    stubFetch({ '/api/v1/me': ME_OK });
    renderApp('/install');
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: /install justbarme on your phone/i }),
      ).toBeInTheDocument(),
    );
  });
});

describe('signup', () => {
  const SIGNUP_START_OK = () => jsonResponse(200, { data: { email: 'ada@example.com' } });
  const SIGNUP_VERIFY_OK = () =>
    jsonResponse(200, {
      data: {
        user: { id: 'user-new', name: 'Ada Owner', email: 'ada@example.com' },
        memberships: [],
        csrf_token: 'test-csrf-token',
      },
    });

  it('walks through details, code entry, and lands in onboarding on success', async () => {
    const user = userEvent.setup();
    stubFetch({
      '/api/v1/me': UNAUTHENTICATED,
      '/api/v1/auth/signup/start': SIGNUP_START_OK,
      '/api/v1/auth/signup/verify': SIGNUP_VERIFY_OK,
    });
    renderApp('/signup');

    await user.type(screen.getByLabelText(/your name/i), 'Ada Owner');
    await user.type(screen.getByLabelText(/^email$/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'correcthorse123');
    await user.click(screen.getByRole('button', { name: /continue/i }));

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /check your email/i })).toBeInTheDocument(),
    );

    await user.type(screen.getByLabelText(/verification code/i), '123456');
    await user.click(screen.getByRole('button', { name: /verify and continue/i }));

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /create your business/i })).toBeInTheDocument(),
    );
  });

  it('shows the already-registered message without advancing to the code step', async () => {
    const user = userEvent.setup();
    stubFetch({
      '/api/v1/me': UNAUTHENTICATED,
      '/api/v1/auth/signup/start': () =>
        jsonResponse(409, {
          error: {
            code: 'EMAIL_ALREADY_REGISTERED',
            message: 'taken',
            request_id: '',
            details: {},
          },
        }),
    });
    renderApp('/signup');

    await user.type(screen.getByLabelText(/your name/i), 'Ada Owner');
    await user.type(screen.getByLabelText(/^email$/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/^password$/i), 'correcthorse123');
    await user.click(screen.getByRole('button', { name: /continue/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/already registered/i));
    expect(screen.queryByRole('heading', { name: /check your email/i })).not.toBeInTheDocument();
  });
});

describe('dashboard tour', () => {
  it('shows the walkthrough on a first visit, has no skip option, and dismisses once completed', async () => {
    const user = userEvent.setup();
    stubFetch({ '/api/v1/me': ME_OK, '/api/v1/health/ready': HEALTH_READY });
    renderApp('/dashboard');

    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: /dashboard walkthrough/i })).toBeInTheDocument(),
    );
    // Skip was deliberately removed so every new signup sees the full tour.
    expect(screen.queryByRole('button', { name: /skip tour/i })).not.toBeInTheDocument();

    // Click through every step -- some steps (the "#more-*" ones) only
    // resolve their spotlight target after DashboardTour's own polling
    // finds it, so wait for each "Next"/"Got it" button rather than
    // assuming it's already there.
    for (let i = 0; i < 20; i++) {
      const gotIt = screen.queryByRole('button', { name: /^got it$/i });
      if (gotIt) {
        await user.click(gotIt);
        break;
      }
      const nextButton = await screen.findByRole('button', { name: /^next$/i });
      await user.click(nextButton);
    }

    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: /dashboard walkthrough/i }),
      ).not.toBeInTheDocument(),
    );
    expect(localStorage.getItem('jb_dashboard_tour_seen')).toBe('true');
  });

  it('does not show again once already seen', async () => {
    // Dashboard's greeting is time-of-day-based -- pin the clock so this
    // test's "good evening" expectation isn't at the mercy of when it runs.
    vi.setSystemTime(new Date('2026-01-01T19:00:00'));
    localStorage.setItem('jb_dashboard_tour_seen', 'true');
    stubFetch({ '/api/v1/me': ME_OK, '/api/v1/health/ready': HEALTH_READY });
    renderApp('/dashboard');

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /good evening/i })).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole('dialog', { name: /dashboard walkthrough/i }),
    ).not.toBeInTheDocument();
  });
});

describe('dashboard connectivity', () => {
  it('reports a healthy service when the backend is reachable', async () => {
    stubFetch({ '/api/v1/me': ME_OK, '/api/v1/health/ready': HEALTH_READY });
    renderApp('/dashboard');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Connected'));
  });

  it('shows offline state without requesting readiness', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    stubFetch({ '/api/v1/me': ME_OK });
    renderApp('/dashboard');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Offline'));
  });

  it('shows a waiting-to-sync status when the service cannot be reached', async () => {
    stubFetch({
      '/api/v1/me': ME_OK,
      '/api/v1/health/ready': () => Promise.reject(new TypeError('network failed')),
    });
    renderApp('/dashboard');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Waiting to sync'));
  });
});
