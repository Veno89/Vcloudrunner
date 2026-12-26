import NextLink from 'next/link';
import type { ComponentProps } from 'react';

/**
 * A link that loads its page when somebody chooses it. Next.js would otherwise load every visible link in
 * advance, and all of them again after each refresh. On a small computer that is most of the work.
 */
export default function Link(props: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={false} {...props} />;
}
