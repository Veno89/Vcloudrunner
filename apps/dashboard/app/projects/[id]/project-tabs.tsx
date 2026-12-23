'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { cn } from '@/lib/utils';

const TABS = [
  { path: '', label: 'Overview' },
  { path: '/versions', label: 'Versions' },
  { path: '/logs', label: 'Logs' },
  { path: '/environment', label: 'Settings' },
  { path: '/storage', label: 'Storage and databases', also: ['/databases'] },
  { path: '/access', label: 'Access', also: ['/domains'] },
  { path: '/automation', label: 'Automation' },
  { path: '/configuration', label: 'Configuration', also: ['/settings'] }
];

export function ProjectTabs({ projectId }: { projectId: string }) {
  const pathname = usePathname();
  const base = `/projects/${projectId}`;

  return (
    <nav aria-label="Project" className="-mx-4 overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
      <ul className="flex gap-1">
        {TABS.map(({ path, label, also = [] }) => {
          const active = path === '' ? pathname === base : [path, ...also].some((item) => pathname.startsWith(`${base}${item}`));
          return (
            <li key={path}>
              <Link href={`${base}${path}`} aria-current={active ? 'page' : undefined} className={cn('block whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
