/** The box mark: three stacked trays, one lit, like applications in a small rack. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <rect x="2.5" y="3" width="19" height="5" rx="1.5" className="fill-primary" />
      <rect x="2.5" y="9.5" width="19" height="5" rx="1.5" className="fill-primary/45" />
      <rect x="2.5" y="16" width="19" height="5" rx="1.5" className="fill-primary/20" />
    </svg>
  );
}
