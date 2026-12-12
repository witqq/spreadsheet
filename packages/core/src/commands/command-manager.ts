// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

import type { Command } from './command';

export type CommandCallback = (command: Command) => void;

export interface CommandManagerConfig {
  /** Maximum number of undo steps. Default: 100. */
  historyLimit?: number;
  /** Called after a command is executed. */
  onAfterExecute?: CommandCallback;
  /** Called after a command is undone. */
  onAfterUndo?: CommandCallback;
  /** Called after a command is redone. */
  onAfterRedo?: CommandCallback;
  /** Called after undo or redo has notified all mutation subscribers. */
  onHistoryApplied?: (command: Command, direction: 'undo' | 'redo') => void;
}

/**
 * Manages command execution with undo/redo stacks.
 *
 * - execute() pushes to undo stack, clears redo stack
 * - undo() pops from undo, pushes to redo
 * - redo() pops from redo, pushes to undo
 * - History is bounded by historyLimit (oldest commands are discarded)
 */
export class CommandManager {
  private readonly subscribers = new Set<(command: Command, direction: 'execute' | 'undo' | 'redo') => void>();
  private readonly undoStack: Command[] = [];
  private readonly redoStack: Command[] = [];
  private readonly pending = new WeakMap<Command,{
    direction:'execute'|'undo'|'redo';
    index:number;
    requested?:'undo'|'redo';
  }>();
  private readonly historyLimit: number;
  private readonly onAfterExecute?: CommandCallback;
  private readonly onAfterUndo?: CommandCallback;
  private readonly onAfterRedo?: CommandCallback;
  private readonly onHistoryApplied?: CommandManagerConfig['onHistoryApplied'];

  constructor(config?: CommandManagerConfig) {
    this.historyLimit = config?.historyLimit ?? 100;
    this.onAfterExecute = config?.onAfterExecute;
    this.onAfterUndo = config?.onAfterUndo;
    this.onAfterRedo = config?.onAfterRedo;
    this.onHistoryApplied = config?.onHistoryApplied;
  }

  /** Execute a command and push it to the undo stack. Clears redo stack. */
  execute(command: Command): void {
    command.execute();
    this.recordApplied(command);
    this.onAfterExecute?.(command);
    this.subscribers.forEach((handler) => handler(command, 'execute'));
  }

  /** Remember an already applied change, e.g. after a retried write is accepted. */
  recordApplied(command: Command): void {
    this.undoStack.push(command);
    this.redoStack.length = 0;

    // Enforce history limit
    if (this.undoStack.length > this.historyLimit) {
      this.undoStack.shift();
    }

  }

  /** Hold a gesture in its original history slot until its writer settles. */
  hold(command: Command, direction: 'execute'|'undo'|'redo' = 'execute'): void {
    const source = direction === 'undo' ? this.undoStack : this.redoStack;
    this.pending.set(command,{ direction, index:source.length });
  }

  /** The writer refused this transition. The caller restores the cell data.
   * A refused history move leaves the previously accepted gesture available. */
  reject(command: Command): 'undo'|'redo'|undefined {
    const move = this.pending.get(command);
    if (!move) return;
    this.pending.delete(command);
    const from = move.direction === 'undo' ? this.redoStack : this.undoStack;
    const index = from.indexOf(command);
    if (index >= 0) from.splice(index,1);
    if (move.direction === 'execute') return;
    const to = move.direction === 'undo' ? this.undoStack : this.redoStack;
    to.splice(move.index,0,command);
    if (to.length > this.historyLimit) to.shift();
    return move.direction;
  }

  /** Resume delivery of a refused move without executing a second gesture.
   * Never move a different entry if the user has since changed the history. */
  resumeMove(command: Command, direction: 'undo'|'redo'): boolean {
    const source = direction === 'undo' ? this.undoStack : this.redoStack;
    if (source.at(-1) !== command || this.pending.has(command)) return false;
    source.pop();
    const target = direction === 'undo' ? this.redoStack : this.undoStack;
    target.push(command);
    return true;
  }

  /** Update a dependent edit in place. Never redirect a delayed undo to another gesture. */
  release(command: Command, replacement: Command = command): void {
    const requested = this.pending.get(command)?.requested;
    this.pending.delete(command);
    for (const stack of [this.undoStack,this.redoStack]) {
      const index = stack.indexOf(command);
      if (index < 0) continue;
      stack[index] = replacement;
      if (index !== stack.length - 1) return;
      if (requested === 'undo' && stack === this.undoStack) this.undo();
      if (requested === 'redo' && stack === this.redoStack) this.redo();
      return;
    }
  }

  /** Undo the last command. A pending gesture is undone after acceptance. */
  undo(): Command | undefined {
    const command = this.undoStack.at(-1);
    if (!command) return undefined;
    const held = this.pending.get(command);
    if (held) {
      held.requested='undo';
      return undefined;
    }
    this.undoStack.pop();
    command.undo();
    this.redoStack.push(command);
    this.onAfterUndo?.(command);
    this.subscribers.forEach((handler) => handler(command, 'undo'));
    this.onHistoryApplied?.(command, 'undo');
    return command;
  }

  /** Redo the last undone command. Returns the redone command, or undefined if stack is empty. */
  redo(): Command | undefined {
    const command = this.redoStack.at(-1);
    if (!command) return undefined;
    const held = this.pending.get(command);
    if (held) {
      held.requested='redo';
      return undefined;
    }
    this.redoStack.pop();
    command.execute();
    this.undoStack.push(command);
    this.onAfterRedo?.(command);
    this.subscribers.forEach((handler) => handler(command, 'redo'));
    this.onHistoryApplied?.(command, 'redo');
    return command;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** Observe actual mutations, including batch paste, autofill, undo and redo. */
  subscribe(handler: (command: Command, direction: 'execute' | 'undo' | 'redo') => void): () => void {
    this.subscribers.add(handler);
    return () => this.subscribers.delete(handler);
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoCount(): number {
    return this.undoStack.length;
  }

  get redoCount(): number {
    return this.redoStack.length;
  }

  /** Drop history invalidated by an external change without executing it. */
  discardWhere(matches: (command: Command) => boolean): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (matches(stack[i])) stack.splice(i, 1);
      }
    }
  }

  /** Clear both undo and redo stacks. */
  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
