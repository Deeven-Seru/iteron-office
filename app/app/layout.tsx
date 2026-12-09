import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ClerkProvider } from '@clerk/nextjs';
import './globals.css';

export const metadata: Metadata = {
  title: 'Iteron Office',
  description: 'Documents, spreadsheets and presentations in one secure workspace.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <ClerkProvider>
          <Suspense fallback={<div className="loading">Loading…</div>}>{children}</Suspense>
        </ClerkProvider>
      </body>
    </html>
  );
}
