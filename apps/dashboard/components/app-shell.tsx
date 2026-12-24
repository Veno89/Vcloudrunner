'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Archive, Database, Gauge, LayoutGrid, Menu, MessageCircleQuestion, Settings, X } from 'lucide-react';

import { Logo } from '@/components/logo';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const NAV_ITEMS = [
  { href: '/', label: 'Overview', icon: Gauge },
  { href: '/projects', label: 'Projects', icon: LayoutGrid },
  { href: '/databases', label: 'Databases', icon: Database },
  { href: '/backups', label: 'Backups', icon: Archive },
  { href: '/assistant', label: 'Assistant', icon: MessageCircleQuestion },
  { href: '/settings', label: 'Settings', icon: Settings }
];

const SIGNED_OUT_PATHS = ['/sign-in', '/register', '/invitations'];

function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();

  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
      {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
        const active = href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
            )}
          >
            <Icon className={cn('h-4 w-4', active && 'text-primary')} aria-hidden="true" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2.5 rounded-md px-3 py-1 text-[0.9375rem] font-semibold tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Logo className="h-5 w-5" />
      Vcloudrunner
    </Link>
  );
}

export function AppShell({ children, account }: { children: ReactNode; account: ReactNode }) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);

  if (SIGNED_OUT_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))) {
    return <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-5 py-10">{children}</main>;
  }

  return (
    <div className="min-h-screen md:grid md:grid-cols-[13.5rem_minmax(0,1fr)]">
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground">
        Skip to content
      </a>

      <aside className="sticky top-0 hidden h-screen flex-col border-r bg-card/50 px-3 py-4 md:flex">
        <div className="mb-5"><Brand /></div>
        <Navigation />
        <div className="mt-auto">{account}</div>
      </aside>

      <header className="sticky top-0 z-30 flex items-center justify-between border-b bg-background px-2 py-2 md:hidden">
        <Brand />
        <Button type="button" variant="ghost" size="icon" aria-expanded={menuOpen} aria-controls="mobile-menu" aria-label={menuOpen ? 'Close menu' : 'Open menu'} onClick={() => setMenuOpen((open) => !open)}>
          {menuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
        </Button>
      </header>
      {menuOpen ? (
        <div id="mobile-menu" className="border-b bg-card px-3 py-3 md:hidden">
          <Navigation onNavigate={() => setMenuOpen(false)} />
          <div className="mt-3 border-t pt-3">{account}</div>
        </div>
      ) : null}

      <main id="content" className="min-w-0 px-4 py-6 sm:px-6 lg:px-9 lg:py-8">
        <div className="mx-auto max-w-[68rem]">{children}</div>
      </main>
    </div>
  );
}
