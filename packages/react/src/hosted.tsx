// SPDX-License-Identifier: BUSL-1.1
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { HostedSpreadsheet as HostedGrid } from '@witqq/spreadsheet-plugins';
import type { HostedSpreadsheetOptions, SpreadsheetPresence } from '@witqq/spreadsheet-plugins';

export interface HostedSpreadsheetProps extends HostedSpreadsheetOptions {
  className?: string;
  style?: CSSProperties;
  presence?: readonly SpreadsheetPresence[];
  /** Called on the first rejected update until the next successful projection. */
  onProjectionError?: (error: unknown) => void;
}

const useCommitEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** React binding for application-owned documents. Mount a separate instance for each document. */
export const HostedSpreadsheet = forwardRef<HostedGrid, HostedSpreadsheetProps>((props, ref) => {
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<HostedGrid | null>(null);
  const latest = useRef(props);
  const painted = useRef(props);
  const rejected = useRef(false);

  useCommitEffect(() => {
    const p = latest.current;
    const grid = new HostedGrid(container.current!, {
      ...p,
      onCommand: (command,id) => latest.current.onCommand(command,id),
      onPending: (command,id) => latest.current.onPending?.(command,id),
      onCommandError: (error,command,id) => latest.current.onCommandError?.(error,command,id),
      onDraftChange: draft => latest.current.onDraftChange?.(draft),
      onDraftOpen: draft => latest.current.onDraftOpen?.(draft),
      onDraftClose: (draft,reason) => latest.current.onDraftClose?.(draft,reason),
      onDraftCancel: draft => latest.current.onDraftCancel?.(draft),
      beforeCommit: draft => latest.current.beforeCommit?.(draft) ?? true,
      getEditorLabel: address => latest.current.getEditorLabel?.(address),
      onReady: engine => latest.current.onReady?.(engine),
      onDetachedDraft: draft => latest.current.onDetachedDraft?.(draft),
      onSelectionChange: selection => latest.current.onSelectionChange?.(selection),
      onLink: url => latest.current.onLink?.(url),
      resolveImage: url => latest.current.resolveImage?.(url),
    });
    instance.current = grid;
    grid.setPresence(p.presence ?? []);
    painted.current = p;
    return () => { grid.destroy(); instance.current = null; };
  }, []);
  useImperativeHandle(ref, () => instance.current!, []);
  useCommitEffect(() => {
    const grid = instance.current;
    if (!grid) return;
    const prev = painted.current;
    latest.current = props;
    try {
      grid.applyProjection({
        snapshot: props.snapshot === prev.snapshot ? undefined : props.snapshot,
        editable: props.editable, editOnTap: props.editOnTap ?? false,
        presence: props.presence === prev.presence ? undefined : props.presence ?? [],
        theme: props.theme, locale: props.locale, defaultColumnWidth: props.defaultColumnWidth,
      });
    } catch (error) {
      latest.current = prev;
      // The host can store the error in React state. Its rerender will offer
      // the same rejected settings again, potentially with new object identities.
      if (rejected.current) return;
      rejected.current = true;
      if (props.onProjectionError) props.onProjectionError(error);
      else if (typeof globalThis.reportError === 'function') globalThis.reportError(error);
      else console.error(error);
      return;
    }
    rejected.current = false;
    painted.current = props;
  }, [props]);
  return <div ref={container} className={props.className} style={{position:'relative',overflow:'hidden',...props.style}} />;
});
HostedSpreadsheet.displayName = 'HostedSpreadsheet';
