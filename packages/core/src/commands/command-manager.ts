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
    requested?:{direction:'undo'|'redo';target:Command};
  }>();
  // Positions in either stack can shift while a write is in flight. Preserve
  // the gesture's order even if an earlier entry is removed or replaced.
  private readonly order = new WeakMap<Command,number>();
  private sequence = 0;
  // The writer still owns an in-flight transition even when a new accepted
  // edit has retired the redo entry or the history limit has evicted it.
  private moving?: Command;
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
    this.pushApplied(command);
    this.onAfterExecute?.(command);
    this.subscribers.forEach((handler) => handler(command, 'execute'));
    if (!this.pending.has(command)) this.commitBranch(command);
  }

  /** Remember an already applied change, e.g. after a retried write is accepted. */
  recordApplied(command: Command, awaitingWriter = false): void {
    this.pushApplied(command);
    if (!awaitingWriter) this.commitBranch(command);
  }

  private pushApplied(command: Command): void {
    this.order.set(command,++this.sequence);
    this.undoStack.push(command);

    // Enforce history limit
    if (this.undoStack.length > this.historyLimit) {
      this.undoStack.shift();
    }

  }

  // Only an accepted edit forks history. Independent later gestures may
  // already have been undone while this edit was waiting for its writer.
  private commitBranch(command: Command): void {
    const position = this.order.get(command)!;
    while (this.redoStack.length && this.order.get(this.redoStack.at(-1)!)! < position)
      this.redoStack.pop();
  }

  /** Hold a gesture in its original history slot until its writer settles. */
  hold(command: Command, direction: 'execute'|'undo'|'redo' = 'execute'): void {
    if (direction !== 'execute') this.moving = command;
    this.pending.set(command,{direction});
  }

  /** The writer refused this transition. The caller restores the cell data.
   * A refused history move leaves the previously accepted gesture available. */
  reject(command: Command): 'undo'|'redo'|undefined {
    if (this.moving === command) this.moving = undefined;
    const move = this.pending.get(command);
    if (!move) return;
    this.pending.delete(command);
    const from = move.direction === 'undo' ? this.redoStack : this.undoStack;
    const index = from.indexOf(command);
    if (index >= 0) from.splice(index,1);
    if (move.direction === 'execute') return;
    const to = move.direction === 'undo' ? this.undoStack : this.redoStack;
    const position = this.order.get(command)!;
    if (move.direction === 'redo' && this.undoStack.some(item =>
      this.order.get(item)! > position && !this.pending.has(item))) return;
    const after = to.findIndex(item => move.direction === 'undo'
      ? this.order.get(item)! > position : this.order.get(item)! < position);
    to.splice(after < 0 ? to.length : after,0,command);
    if (to.length > this.historyLimit) to.shift();
    return move.direction;
  }

  /** Resume delivery of a refused move without executing a second gesture.
   * Never move a different entry if the user has since changed the history. */
  resumeMove(command: Command, direction: 'undo'|'redo'): boolean {
    const source = direction === 'undo' ? this.undoStack : this.redoStack;
    if (source.at(-1) !== command || this.blockingMove(command) ||
        (direction === 'redo' && !this.canRedo())) return false;
    source.pop();
    const target = direction === 'undo' ? this.redoStack : this.undoStack;
    target.push(command);
    return true;
  }

  /** Update a dependent edit in place. Never redirect a delayed undo to another gesture. */
  release(command: Command, replacement: Command = command): void {
    const move = this.pending.get(command);
    const requested = move?.requested;
    if (this.moving === command) this.moving = undefined;
    this.pending.delete(command);
    if (move?.direction === 'execute' && !this.pending.has(replacement)) this.commitBranch(command);
    for (const stack of [this.undoStack,this.redoStack]) {
      const index = stack.indexOf(command);
      if (index < 0) continue;
      if (replacement !== command) this.order.set(replacement,this.order.get(command)!);
      stack[index] = replacement;
      break;
    }
    // A newer accepted edit can retire the completed move itself. Only
    // the identity of the next requested target determines eligibility.
    if (!requested) return;
    const source = requested.direction === 'undo' ? this.undoStack : this.redoStack;
    if (source.at(-1) !== (requested.target === command ? replacement : requested.target)) return;
    if (requested.direction === 'undo') this.undo();
    else this.redo();
  }

  private blockingMove(target: Command) {
    return this.pending.get(target) ?? (this.moving && this.pending.get(this.moving));
  }

  private deferMove(target: Command, direction: 'undo'|'redo'): boolean {
    const held = this.blockingMove(target);
    if (!held) return false;
    held.requested = {direction,target};
    return true;
  }

  /** Undo the last command. A pending gesture is undone after acceptance. */
  undo(): Command | undefined {
    const command = this.undoStack.at(-1);
    if (!command) return undefined;
    if (this.deferMove(command,'undo')) return undefined;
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
    if (!command || !this.canRedo()) return undefined;
    if (this.deferMove(command,'redo')) return undefined;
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
    return this.redoCount > 0;
  }

  get undoCount(): number {
    return this.undoStack.length;
  }

  get redoCount(): number {
    if (!this.redoStack.length) return 0;
    // Hide the previous branch during an optimistic write. A refusal makes
    // it available again without reconstructing a stale copy of the stack.
    const next = this.order.get(this.redoStack.at(-1)!)!;
    const provisional = this.undoStack.some(item => this.order.get(item)! > next);
    return provisional ? 0 : this.redoStack.length;
  }

  /** Drop history invalidated by an external change without executing it. */
  discardWhere(matches: (command: Command) => boolean): void {
    if (this.moving && matches(this.moving)) {
      this.pending.delete(this.moving);
      this.moving = undefined;
    }
    for (const stack of [this.undoStack, this.redoStack]) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (matches(stack[i])) {
          this.pending.delete(stack[i]);
          stack.splice(i, 1);
        }
      }
    }
  }

  /** Clear both undo and redo stacks. */
  clear(): void {
    this.moving = undefined;
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
