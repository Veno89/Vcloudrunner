import './globals.css';
import type { Metadata } from 'next';
import { Suspense, type ReactNode } from 'react';

import { AccountMenu } from '@/components/account-menu';
import { AppShell } from '@/components/app-shell';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';

export const metadata: Metadata = {
  title: { default: 'Vcloudrunner', template: '%s – Vcloudrunner' },
  description: 'Your own applications, hosted on this computer.'
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen antialiased">
        <TooltipProvider delayDuration={300}>
          <AppShell account={<Suspense fallback={null}><AccountMenu /></Suspense>}>{children}</AppShell>
          <Toaster />
        </TooltipProvider>
      </body>
    </html>
  );
}
