import type { Page } from '@playwright/test';
import { fixtureEmail, loginAdmin, expectLogin, logoutAdmin, type AdminSession } from '../src/api/auth';
import { env } from '../src/env';

type Role = 'accountant' | 'company-admin';
type BrowserRole = Role | 'supplier' | 'head';

export function isolatedOrigins() {
  if (env.mode !== 'isolated' || !env.password || !env.frontendUrl || !env.apiOrigin) {
    throw new Error('A disposable fixture and explicit local frontend/API origins are required.');
  }
  for (const value of [env.frontendUrl, env.apiOrigin]) {
    const url = new URL(value);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.origin !== value) {
      throw new Error('Only explicit HTTP loopback origins are permitted.');
    }
  }
  return { frontend: env.frontendUrl, api: env.apiOrigin, password: env.password };
}

export async function withActor<T>(
  role: Role, use: (session: AdminSession) => Promise<T>, namespace = env.namespace,
) {
  const { api, password } = isolatedOrigins();
  const session = expectLogin(role, await loginAdmin(api, fixtureEmail(namespace, role), password));
  try {
    return await use(session);
  } finally {
    await logoutAdmin(session);
  }
}

export async function openAs(page: Page, role: BrowserRole, session: AdminSession, surface = role === 'supplier' ? 'ASABPrototype' : 'CompanyDashboard') {
  const { api, frontend } = isolatedOrigins();
  await page.route('**/*', route => {
    const origin = new URL(route.request().url()).origin;
    return [api, frontend].includes(origin) ? route.continue() : route.abort();
  });
  await page.addInitScript(({ accessToken, refreshToken, frontend, role, surface }) => {
    if (location.origin !== frontend) return;
    localStorage.setItem('asab_lang', 'en');
    localStorage.setItem('asab_entry_selection', JSON.stringify({ slug: 'asab/' + surface, role }));
    sessionStorage.setItem('asab.tokens', JSON.stringify({ accessToken, refreshToken }));
  }, { accessToken: session.accessToken, refreshToken: session.refreshToken, frontend, role, surface });
  await page.goto(frontend);
}
