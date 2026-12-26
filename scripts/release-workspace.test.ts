import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { openReleaseWorkspace } from './release-workspace.mjs';

const evidence = 'candidate-evidence.json';

function fixture() {
  const base = path.resolve(import.meta.dirname, '../test-results');
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempDisposableSync(path.join(base, 'release-test-'));
}

it('reuses only identical candidates and preserves prior evidence after a failure', async () => {
  using root = fixture();
  function accept(sourceDirty = false, bytes = 'package') {
    using check = openReleaseWorkspace(root.path);
    fs.mkdirSync(path.join(check.scratch, 'extracted-core'));
    fs.mkdirSync(path.join(check.scratch, 'consumer/node_modules'), { recursive: true });
    fs.writeFileSync(path.join(check.assets, 'package.tgz'), bytes);
    fs.writeFileSync(path.join(check.assets, 'manifest.json'), '{}');
    return path.dirname(check.accept({ sourceDirty, releaseManifest: { filename: 'manifest.json' } }));
  }
  const first = accept();
  const file = path.join(first, 'package.tgz');
  const inode = fs.statSync(file).ino;
  for (let index = 0; index < 10; index++) expect(accept()).toBe(first);
  expect(fs.statSync(file).ino).toBe(inode);
  expect(fs.readdirSync(first).sort()).toEqual([evidence, 'manifest.json', 'package.tgz']);
  const second = accept(true);
  expect(second).not.toBe(first);
  expect(() => accept(false, 'mismatch')).toThrow('Different bytes');
  expect(fs.readFileSync(file, 'utf8')).toBe('package');
  const fail = async () => {
    using check = openReleaseWorkspace(root.path);
    fs.writeFileSync(path.join(check.assets, 'incomplete.tgz'), '');
    await check.run(process.execPath, ['-e', 'throw Error("broken consumer")']);
  };
  await expect(fail()).rejects.toThrow('broken consumer');
  expect(fs.readFileSync(path.join(root.path, evidence), 'utf8')).toBe(
    fs.readFileSync(path.join(second, evidence), 'utf8'),
  );
  expect(fs.readdirSync(root.path).sort()).toEqual(
    [evidence, path.basename(first), path.basename(second)].sort(),
  );
});

it('publishes only after cleanup and leaves concurrent success intact on cleanup failure', () => {
  using root = fixture();
  const latest = path.join(root.path, evidence);
  const manifest = { filename: 'manifest.json' };
  fs.writeFileSync(latest, 'previous');
  using failing = openReleaseWorkspace(root.path);
  using concurrent = openReleaseWorkspace(root.path);
  const remove = fs.rmSync;
  using spy = vi.spyOn(fs, 'rmSync').mockImplementation((target, options) => {
    if (target !== failing.scratch) return remove(target, options);
    expect(fs.readFileSync(latest, 'utf8')).toBe('previous');
    concurrent.accept({ version: 'concurrent', releaseManifest: manifest });
    throw new Error('cleanup failed');
  });
  expect(() => failing.accept({ version: 'failing', releaseManifest: manifest })).toThrow('cleanup failed');
  expect(JSON.parse(fs.readFileSync(latest, 'utf8')).version).toBe('concurrent');
  expect(spy).toHaveBeenCalledWith(failing.scratch, expect.anything());
});

it('recovers an interrupted run while preserving concurrent and unrelated directories', async () => {
  using root = fixture();
  const foreign = path.join(root.path, '.spreadsheet-check-9999999-ABCdef');
  fs.mkdirSync(foreign);
  fs.writeFileSync(path.join(foreign, 'owner'), 'foreign');
  fs.symlinkSync(foreign, path.join(root.path, '.spreadsheet-check-9999999-ZYXwvu'), 'dir');
  const initial = fs.readdirSync(root.path).sort();
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { openReleaseWorkspace } from './release-workspace.mjs';
    const check = openReleaseWorkspace(${JSON.stringify(root.path)});
    process.on('message', () => {});
    process.send(check.scratch);
  `], { cwd: import.meta.dirname, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exit = once(child, 'exit');
  let scratch: string;
  try {
    [scratch] = await Promise.race([
      once(child, 'message'),
      exit.then(() => { throw new Error('Workspace process exited before reporting its path'); }),
    ]);
    using concurrent = openReleaseWorkspace(root.path);
    expect(fs.existsSync(scratch)).toBe(true);
    expect(fs.existsSync(concurrent.scratch)).toBe(true);
  } finally {
    child.kill('SIGKILL');
    await exit;
  }
  expect(fs.existsSync(scratch)).toBe(true);
  for (const childMarker of ['child-pending', `child-${process.pid}`]) {
    const marker = path.join(path.dirname(scratch), childMarker);
    fs.writeFileSync(marker, '');
    using next = openReleaseWorkspace(root.path);
    expect(fs.existsSync(next.scratch)).toBe(true);
    expect(fs.existsSync(scratch)).toBe(true);
    fs.unlinkSync(marker);
  }
  {
    using recovery = openReleaseWorkspace(root.path);
    expect(fs.existsSync(recovery.scratch)).toBe(true);
  }
  expect(fs.readdirSync(root.path).sort()).toEqual(initial);
  expect(fs.readFileSync(path.join(foreign, 'owner'), 'utf8')).toBe('foreign');
});
