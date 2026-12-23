'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { cancelFolderImport, startFolderImport } from '@/app/hosting-actions';
import type { FolderImport } from '@/lib/hosting';

const POLL_MS = 700;

export type FolderImportState =
  | { phase: 'idle' }
  | { phase: 'working'; current: FolderImport }
  | { phase: 'error'; message: string; code: string };

/** Starts a folder import and follows it until it is ready, cancelled or failed. */
export function useFolderImport(onReady: (result: FolderImport) => void) {
  const [state, setState] = useState<FolderImportState>({ phase: 'idle' });
  const [activeId, setActiveId] = useState<string | null>(null);
  const callback = useRef(onReady);
  callback.current = onReady;

  const start = useCallback(async (input: { projectId?: string; chooseFolder?: boolean; noCache?: boolean } = {}) => {
    const result = await startFolderImport(input);
    if (!result.ok) {
      setState({ phase: 'error', message: result.message, code: result.code });
      return;
    }
    setState({ phase: 'working', current: result.data });
    setActiveId(result.data.id);
  }, []);

  const cancel = useCallback(async () => {
    if (activeId) {
      setActiveId(null);
      setState({ phase: 'idle' });
      await cancelFolderImport(activeId);
    }
  }, [activeId]);

  useEffect(() => {
    if (!activeId) {
      return;
    }

    let stopped = false;
    const poll = async () => {
      const response = await fetch(`/api/folder-imports/${activeId}`, { cache: 'no-store' }).catch(() => null);
      if (stopped) {
        return;
      }
      const current = response?.ok ? await response.json() as FolderImport : null;
      if (current && !stopped) {
        if (current.status === 'ready') {
          setActiveId(null);
          setState({ phase: 'idle' });
          callback.current(current);
          return;
        }
        if (current.status === 'cancelled') {
          setActiveId(null);
          setState({ phase: 'idle' });
          return;
        }
        if (current.status === 'failed') {
          setActiveId(null);
          setState({ phase: 'error', message: current.error?.message ?? 'The folder could not be copied.', code: current.error?.code ?? 'COPY_FAILED' });
          return;
        }
        setState({ phase: 'working', current });
      }
      timer = setTimeout(() => void poll(), POLL_MS);
    };
    let timer = setTimeout(() => void poll(), POLL_MS);

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [activeId]);

  return { state, start, cancel, reset: () => setState({ phase: 'idle' }) };
}

export function describeImport(current: FolderImport) {
  if (current.status === 'choosing') {
    return 'Choose the folder in the window that opened on this computer.';
  }
  if (current.status === 'pending') {
    return 'Opening the folder';
  }
  return current.fileCount > 0 ? `Copying ${current.fileCount.toLocaleString('en')} files` : 'Copying the folder';
}
