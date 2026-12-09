import { auth, currentUser } from '@clerk/nextjs/server';
import type { Identity } from './access-pure';

export async function getIdentity(): Promise<Identity | null> {
  const { userId, orgId } = await auth();
  if (!userId) return null;
  return { userId, tenantId: orgId || userId };
}

export async function requireIdentity(): Promise<Identity> {
  const identity = await getIdentity();
  if (!identity) { const e = new Error('Unauthorized'); (e as Error & { status: number }).status = 401; throw e; }
  return identity;
}

export async function getDisplayName(userId: string): Promise<string> {
  try {
    const user = await currentUser();
    if (user?.id === userId) {
      return [user.firstName, user.lastName].filter(Boolean).join(' ').trim()
        || user.username || user.primaryEmailAddress?.emailAddress || 'User';
    }
  } catch { /* best-effort */ }
  return 'User';
}

export function jsonError(message: string, status = 400): Response {
  return Response.json({ error: message }, { status });
}
