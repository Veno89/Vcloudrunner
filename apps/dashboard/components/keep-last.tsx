'use client';

import { useState, type ReactNode } from 'react';

import { Notice } from '@/components/notice';

interface KeepLastProps {
  /** Set when the page could not be loaded this time. */
  problem?: { title: string; detail?: string | null } | null;
  /** Set when something around this part reports the problem already. */
  quiet?: boolean;
  children?: ReactNode;
}

/**
 * Keeps what was on the page when a refresh fails. Otherwise a moment without an answer would replace the
 * page by an error, and everything that a person typed into it would be lost.
 */
export function KeepLast({ problem = null, quiet = false, children }: KeepLastProps) {
  const [last, setLast] = useState<ReactNode>(problem ? null : children);
  if (!problem && last !== children) {
    setLast(children);
  }
  const content = problem ? last : children;

  return (
    <>
      {problem && !content ? <Notice level="error" title={problem.title}>{problem.detail ?? 'It is tried again in a moment.'}</Notice> : null}
      {problem && content && !quiet ? <div className="mb-6"><Notice level="warning" title="Vcloudrunner does not answer at the moment">What you see here is from a moment ago. It is tried again by itself.</Notice></div> : null}
      {content}
    </>
  );
}
