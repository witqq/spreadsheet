// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

// The grid can sit in a non-editable block inside a rich-text editor.
// Ask the nearest boundary so a field inside the grid keeps its own input.
export function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const field = target.closest('input, textarea, [contenteditable]');
  return (
    field instanceof HTMLElement && (field.isContentEditable || field.matches('input, textarea'))
  );
}
