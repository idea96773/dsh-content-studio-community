/** Local visual edits are namespaced by account, article and signed source version. */
let opening: Promise<IDBDatabase> | undefined;
function database(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('dsh-studio-visual', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('edits');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    void opening.catch(() => { opening = undefined; });
  }
  return opening;
}
export async function loadVisualEdit<T>(key: string): Promise<T | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const read = db.transaction('edits').objectStore('edits').get(key);
    read.onsuccess = () => resolve(read.result as T | undefined);
    read.onerror = () => reject(read.error);
  });
}
export async function saveVisualEdit(key: string, value: unknown): Promise<void> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('edits', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? Error('本机存储未保存'));
    tx.objectStore('edits').put(value, key);
  });
}
