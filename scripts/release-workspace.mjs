import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const evidenceName = 'candidate-evidence.json';

function owner(directory) {
  const { dev, ino, uid } = fs.lstatSync(directory, { bigint: true });
  return JSON.stringify([hostname(), path.basename(directory), String(dev), String(ino), String(uid)]);
}

function exited(pid) {
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

// A killed check can leave an npm process running. Only reclaim our own private
// workspaces after both processes are gone. Moving one claims it for this run.
function collectInterruptedChecks(root, scratch) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const match = /^\.spreadsheet-check-([1-9]\d*)-[a-zA-Z0-9]{6}$/u.exec(entry.name);
    if (!entry.isDirectory() || !match || !exited(match[1])) continue;
    const directory = path.join(root, entry.name);
    const marker = path.join(directory, 'owner');
    try {
      const info = fs.lstatSync(directory);
      if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) continue;
      if (!fs.lstatSync(marker).isFile() || fs.readFileSync(marker, 'utf8') !== owner(directory)) continue;
      const children = fs.readdirSync(directory).filter(name => name.startsWith('child-'));
      if (!children.every(name => /^child-[1-9]\d*$/u.test(name) && exited(name.slice(6)))) continue;
      fs.renameSync(directory, path.join(scratch, entry.name));
    } catch (error) {
      // Unmarked lookalikes and directories already claimed by another run.
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

function retainAssets(assets, destination) {
  if (!fs.lstatSync(destination, { throwIfNoEntry: false })) {
    try {
      fs.renameSync(assets, destination);
      return;
    } catch (error) {
      // Another check can finish with the same result between lookup and rename.
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
    }
  }
  assert.ok(fs.lstatSync(destination).isDirectory(), `Invalid candidate: ${destination}`);
  const files = fs.readdirSync(assets).sort();
  assert.deepEqual(fs.readdirSync(destination).sort(), files, `Different inventory: ${destination}`);
  for (const file of files) {
    const existing = path.join(destination, file);
    assert.ok(fs.lstatSync(existing).isFile(), `Invalid asset: ${existing}`);
    assert.ok(fs.readFileSync(existing).equals(fs.readFileSync(path.join(assets, file))),
      `Different bytes: ${existing}`);
  }
}

export function openReleaseWorkspace(root) {
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, `.spreadsheet-check-${process.pid}-`));
  const scratch = path.join(directory, 'work');
  const marker = path.join(directory, 'owner');
  let closed = false;
  function cleanup() {
    if (closed) return;
    closed = true;
    // Keep the ownership marker until all potentially large data is gone.
    fs.rmSync(scratch, { recursive: true, force: true });
    fs.rmSync(directory, { recursive: true, force: true });
  }
  try {
    fs.writeFileSync(marker, owner(directory));
    fs.mkdirSync(scratch);
    collectInterruptedChecks(root, scratch);
    const assets = path.join(scratch, 'assets');
    fs.mkdirSync(assets);
    return {
      scratch,
      assets,
      async run(command, args, options) {
        // Do not reclaim a workspace if the parent dies before recording the PID.
        const pending = path.join(directory, 'child-pending');
        fs.writeFileSync(pending, '');
        const task = execute(command, args, options);
        const child = path.join(directory, `child-${task.child.pid}`);
        let interrupted;
        const interrupt = signal => {
          interrupted = signal;
          task.child.kill();
        };
        const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
        for (const signal of signals) process.on(signal, interrupt);
        try {
          try {
            fs.renameSync(pending, child);
          } catch (error) {
            task.child.kill();
            await task.catch(() => {});
            throw error;
          }
          const { stdout } = await task;
          if (interrupted) throw new Error(`Package check interrupted by ${interrupted}`);
          return stdout;
        } finally {
          for (const signal of signals) process.off(signal, interrupt);
          fs.rmSync(child, { force: true });
        }
      },
      accept(evidence) {
        const id = createHash('sha256').update(JSON.stringify([root, evidence])).digest('hex');
        const destination = path.join(root, `candidate-${id}`);
        const manifestPath = path.join(destination, evidence.releaseManifest.filename);
        const record = {
          ...evidence,
          releaseManifest: { path: manifestPath, ...evidence.releaseManifest },
        };
        const json = `${JSON.stringify(record, null, 2)}\n`;
        fs.writeFileSync(path.join(assets, evidenceName), json);
        retainAssets(assets, destination);
        cleanup();

        // Commit last. Rolling back a failed run could overwrite a concurrent success.
        const latest = `${directory}.json`;
        fs.copyFileSync(path.join(destination, evidenceName), latest, fs.constants.COPYFILE_EXCL);
        try {
          fs.renameSync(latest, path.join(root, evidenceName));
        } catch (error) {
          fs.unlinkSync(latest);
          throw error;
        }
        return manifestPath;
      },
      [Symbol.dispose]: cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
