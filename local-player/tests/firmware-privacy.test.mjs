import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

test('distributed firmware contains no Windows user paths or local home/checkout paths', async () => {
  const directory = new URL('../firmware/', import.meta.url);
  const checkout = fileURLToPath(new URL('../..', import.meta.url));
  const privatePaths = [homedir(), checkout].flatMap(path => [path, path.replaceAll('\\', '/')]);
  const images = (await readdir(directory)).filter(name => name.endsWith('.bin'));
  assert.equal(images.length, 4);
  for (const name of images) {
    const data = await readFile(new URL(name, directory));
    assert.doesNotMatch(data.toString('latin1'), /[A-Z]:[\\/]Users[\\/]/i, `${name} exposes a Windows user path`);
    for (const privatePath of privatePaths) {
      assert.equal(data.includes(Buffer.from(privatePath)), false, `${name} exposes a local build path`);
    }
  }
});
