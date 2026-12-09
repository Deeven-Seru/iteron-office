import { clerkMiddleware } from '@clerk/nextjs/server';

// Protect pages/APIs inside components and route handlers; middleware keeps
// Clerk session context attached. Fine-grained checks remain server-side.
export default clerkMiddleware();

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|assets|.*\\..*).*)',
    '/(api|trpc)(.*)',
  ],
};
