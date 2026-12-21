import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLibrary, folderEntries, breadcrumbs } from '../library.mjs';

const file = path => ({ name: path.split('/').at(-1), webkitRelativePath: path, type: '' });

test('folder selection shows immediate children and preserves exact pairing inside each directory', () => {
  const library = buildLibrary([
    file('Collection/clip.mp4'), file('Collection/clip.funscript'),
    file('Collection/Scenes/clip.mp4'), file('Collection/Scenes/clip.funscript'),
    file('Collection/Scenes/clip2.mp4'), file('Collection/Scenes/Deeper/clip.mp4'),
    file('Collection/Other/clip.funscript'), file('Collection/Other/CLIP.mp4'),
  ]);
  const root = folderEntries(library, 'Collection');
  assert.equal(library.root.total, 5);
  assert.deepEqual(root.folders.map(f => f.name), ['Other', 'Scenes']);
  assert.deepEqual(root.videos.map(p => p.video.name), ['clip.mp4']);
  assert.equal(root.videos[0].script.webkitRelativePath, 'Collection/clip.funscript');
  const scenes = folderEntries(library, 'Collection/Scenes');
  assert.equal(scenes.videos[0].script.webkitRelativePath, 'Collection/Scenes/clip.funscript');
  assert.equal(scenes.videos[1].script, null);
  assert.equal(folderEntries(library, 'Collection/Other').videos[0].script, null);
  const deeper = library.folders.get('Collection/Scenes/Deeper');
  assert.deepEqual(breadcrumbs(deeper).map(f => f.name), ['Collection', 'Scenes', 'Deeper']);
  assert.equal(deeper.parent.path, 'Collection/Scenes');
  assert.equal(library.root.parent, null);
});

test('folders containing unsupported files remain visible, including libraries without video', () => {
  const library = buildLibrary([file('Archive/Notes/notes.txt'), file('Archive/Notes/More/info.json')]);
  assert.equal(library.root.total, 0);
  assert.equal(folderEntries(library, 'Archive').folders[0].name, 'Notes');
  assert.equal(folderEntries(library, 'Archive/Notes').folders[0].name, 'More');
  assert.equal(folderEntries(library, 'Archive/Notes/More').videos.length, 0);
});

test('filtering searches direct child names, handles case/whitespace, and sorts numbers naturally', () => {
  const library = buildLibrary([
    file('Clips/Set10/a.txt'), file('Clips/Set2/a.txt'),
    file('Clips/clip10.mp4'), file('Clips/clip2.mp4'), file('Clips/Else/clip2.mp4'),
  ]);
  const all = folderEntries(library, 'Clips');
  assert.deepEqual(all.folders.map(f => f.name), ['Else', 'Set2', 'Set10']);
  assert.deepEqual(all.videos.map(p => p.video.name), ['clip2.mp4', 'clip10.mp4']);
  assert.deepEqual(folderEntries(library, 'Clips', '  SET  ').folders.map(f => f.name), ['Set2', 'Set10']);
  assert.equal(folderEntries(library, 'Clips', 'CLIP2').videos.length, 1);
  assert.equal(folderEntries(library, 'Clips', 'missing').videos.length, 0);
  assert.throws(() => folderEntries(library, 'not-in-library'));
});

test('loose file selection and an empty collection have a usable root', () => {
  const library = buildLibrary([{ name: 'a.mp4' }, { name: 'a.funscript' }]);
  assert.equal(library.root.path, ''); assert.equal(library.root.name, 'Selected files');
  assert.equal(library.root.videos[0].script.name, 'a.funscript');
  const empty = buildLibrary([]);
  assert.equal(empty.root.total, 0); assert.equal(folderEntries(empty, '').folders.length, 0);
});

test('conflicting video stems stay visible as conflicts and special directory names are safe Map keys', () => {
  const library = buildLibrary([
    file('Library/__proto__/clip.mp4'), file('Library/__proto__/clip.webm'),
    file('Library/__proto__/clip.funscript'), file('Library/constructor/single.mp4'),
  ]);
  const conflict = folderEntries(library, 'Library/__proto__').videos[0];
  assert.equal(conflict.ambiguous, true); assert.equal(conflict.script, null);
  assert.equal(library.root.total, 2);
  assert.equal(folderEntries(library, 'Library/constructor').videos[0].video.name, 'single.mp4');
});
