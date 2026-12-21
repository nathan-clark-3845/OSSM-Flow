import { matchFiles } from './core.mjs';

const compareNames = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

export function buildLibrary(input) {
  const files = Array.from(input);
  const firstPath = files[0]?.webkitRelativePath;
  const prefix = firstPath?.includes('/') ? firstPath.split('/')[0] : '';
  const rootPath = prefix && files.every(file => file.webkitRelativePath?.startsWith(prefix + '/')) ? prefix : '';
  const root = { name: rootPath || 'Selected files', path: rootPath, parent: null, folders: [], videos: [], total: 0 };
  const folders = new Map([[rootPath, root]]);
  function directory(path) {
    if (folders.has(path)) return folders.get(path);
    const slash = path.lastIndexOf('/');
    const parentPath = slash < 0 ? '' : path.slice(0, slash);
    const parent = directory(parentPath);
    const node = { name: path.slice(slash + 1), path, parent, folders: [], videos: [], total: 0 };
    folders.set(path, node); parent.folders.push(node);
    return node;
  }
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    const slash = path.lastIndexOf('/');
    directory(slash < 0 ? '' : path.slice(0, slash));
  }
  const pairs = matchFiles(files);
  for (const pair of pairs) {
    const slash = pair.key.lastIndexOf('/');
    const folder = directory(slash < 0 ? '' : pair.key.slice(0, slash));
    folder.videos.push(pair);
    for (let node = folder; node; node = node.parent) ++node.total;
  }
  for (const node of folders.values()) {
    node.folders.sort((a, b) => compareNames(a.name, b.name));
    node.videos.sort((a, b) => compareNames(a.video.name, b.video.name));
  }
  return { root, folders, pairs };
}

export function folderEntries(library, path, query = '') {
  const folder = library.folders.get(path);
  if (!folder) throw Error('Folder is not in the selected library.');
  const search = query.trim().toLocaleLowerCase();
  return {
    folder,
    folders: folder.folders.filter(child => child.name.toLocaleLowerCase().includes(search)),
    videos: folder.videos.filter(pair => pair.video.name.toLocaleLowerCase().includes(search)),
  };
}

export function breadcrumbs(folder) {
  const result = [];
  for (let node = folder; node; node = node.parent) result.unshift(node);
  return result;
}
